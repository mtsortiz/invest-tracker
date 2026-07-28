import { NextRequest, NextResponse } from "next/server";

type AssetType = "stock" | "crypto" | "cedear";

type AssetOption = {
  symbol: string;
  name: string;
  assetType: AssetType;
  displaySymbol: string;
  market?: string;
};

function parseType(value: string | null): AssetType | null {
  return value === "stock" || value === "crypto" || value === "cedear" ? value : null;
}

function sanitizeQuery(value: string | null): string {
  return value?.trim().slice(0, 80) ?? "";
}

async function searchStocks(query: string, assetType: AssetType = "stock"): Promise<AssetOption[]> {
  const url = new URL("https://query2.finance.yahoo.com/v1/finance/search");
  url.searchParams.set("q", query);
  url.searchParams.set("quotesCount", "8");
  url.searchParams.set("newsCount", "0");
  url.searchParams.set("lang", "en-US");
  url.searchParams.set("region", "US");
  url.searchParams.set("enableFuzzyQuery", "true");

  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return [];

  const data = (await res.json()) as {
    quotes?: Array<{
      symbol?: string;
      shortname?: string;
      longname?: string;
      exchDisp?: string;
      quoteType?: string;
    }>;
  };

  return (data.quotes ?? [])
    .filter((item) => item.symbol && (item.quoteType === "EQUITY" || item.quoteType === "ETF"))
    .map((item) => {
      const rawSym = item.symbol!.toUpperCase();
      const symbol = assetType === "cedear" && !rawSym.endsWith(".BA") ? `${rawSym}.BA` : rawSym;
      const displaySymbol = rawSym.replace(/\.BA$/i, "");
      return {
        symbol,
        name: item.shortname || item.longname || displaySymbol,
        assetType,
        displaySymbol,
        market: assetType === "cedear" ? "CEDEAR (BYMA)" : item.exchDisp,
      };
    })
    .slice(0, 8);
}

async function searchCrypto(query: string): Promise<AssetOption[]> {
  const url = new URL("https://api.coingecko.com/api/v3/search");
  url.searchParams.set("query", query);

  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return [];

  const data = (await res.json()) as {
    coins?: Array<{
      id?: string;
      name?: string;
      symbol?: string;
      market_cap_rank?: number | null;
    }>;
  };

  return (data.coins ?? [])
    .filter((item) => item.id && item.name && item.symbol)
    .slice(0, 8)
    .map((item) => {
      const upper = item.symbol!.toUpperCase();
      return {
        symbol: `${upper}USDT`,
        name: item.name!,
        assetType: "crypto" as const,
        displaySymbol: upper,
        market: item.market_cap_rank ? `Rank #${item.market_cap_rank}` : undefined,
      };
    });
}

export async function GET(req: NextRequest) {
  const type = parseType(req.nextUrl.searchParams.get("type"));
  const query = sanitizeQuery(req.nextUrl.searchParams.get("q"));

  if (!type || query.length < 2) {
    return NextResponse.json({ assets: [] });
  }

  const assets = type === "crypto" ? await searchCrypto(query) : await searchStocks(query, type);
  return NextResponse.json({ assets });
}
