import { NextResponse } from "next/server";
import { prisma } from "@/src/lib/prisma";
import { auth } from "@/auth";
import { getCedearRatio } from "@/src/lib/cedears";

type AssetType = "stock" | "crypto" | "ars" | "cedear";

type Tx = {
  assetType: AssetType;
  side: "buy" | "sell";
  symbol: string;
  quantity: number;
  price: number;
  currency: string;
  date: Date;
};

type Point = {
  label: string;
  value: number;
};

const CRYPTO_ID_MAP: Record<string, string> = {
  btc: "bitcoin",
  eth: "ethereum",
  sol: "solana",
  ada: "cardano",
  xrp: "ripple",
  bnb: "binancecoin",
  doge: "dogecoin",
  dot: "polkadot",
  link: "chainlink",
  avax: "avalanche-2",
};

function normalizeStockSymbol(symbol: string): string {
  if (symbol.includes(".")) return symbol.toLowerCase();
  return `${symbol.toLowerCase()}.us`;
}

function baseCryptoSymbol(symbol: string): string {
  return symbol.replace(/USDT$/i, "").replace(/USD$/i, "").toLowerCase();
}

function listDays(start: Date, end: Date): string[] {
  const days: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const limit = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));

  while (cursor <= limit) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return days;
}

function resolvePointPrice(point: string, history: Map<string, number>): number | null {
  if (history.has(point)) return history.get(point) ?? null;

  const keys = Array.from(history.keys()).sort();
  let chosen: string | null = null;
  for (const key of keys) {
    if (key <= point) {
      chosen = key;
    } else {
      break;
    }
  }

  return chosen ? history.get(chosen) ?? null : null;
}

async function fetchStockDaily(symbol: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();

  try {
    const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1y`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      cache: "no-store",
    });
    if (!res.ok) return map;

    const data = await res.json() as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };

    const result = data.chart?.result?.[0];
    const timestamps = result?.timestamp || [];
    const closes = result?.indicators?.quote?.[0]?.close || [];

    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const close = closes[i];
      if (typeof ts === "number" && typeof close === "number" && close > 0) {
        const dateStr = new Date(ts * 1000).toISOString().slice(0, 10);
        map.set(dateStr, close);
      }
    }
  } catch (err) {
    console.error(`Error fetching Yahoo daily for ${symbol}:`, err);
  }

  return map;
}

async function fetchCryptoDaily(symbol: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const base = baseCryptoSymbol(symbol);
  const coinId = CRYPTO_ID_MAP[base];
  if (!coinId) return map;

  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=max`, {
      cache: "no-store",
    });
    if (!res.ok) return map;

    const data = (await res.json()) as { prices?: Array<[number, number]> };
    const prices = Array.isArray(data.prices) ? data.prices : [];

    for (const [timestamp, price] of prices) {
      if (!Number.isFinite(price) || price <= 0) continue;
      const key = new Date(timestamp).toISOString().slice(0, 10);
      map.set(key, price);
    }
  } catch {
    return map;
  }

  return map;
}

function holdingsAtPoint(transactions: Tx[], point: string): Map<string, { assetType: AssetType; qty: number; symbol: string; currency: string }> {
  const [year, month, day] = point.split("-").map(Number);
  const pointEnd = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  const byKey = new Map<string, { assetType: AssetType; qty: number; symbol: string; currency: string }>();

  for (const tx of transactions) {
    if (tx.date > pointEnd) continue;
    const key = `${tx.symbol}:${tx.currency}`;
    const current = byKey.get(key) ?? { assetType: tx.assetType, qty: 0, symbol: tx.symbol, currency: tx.currency };

    if (tx.side === "buy") {
      current.qty += tx.quantity;
    } else {
      const sellQty = Math.min(tx.quantity, current.qty);
      current.qty -= sellQty;
      if (current.qty < 1e-10) current.qty = 0;
    }

    byKey.set(key, current);
  }

  const holdings = new Map<string, { assetType: AssetType; qty: number; symbol: string; currency: string }>();
  for (const [key, value] of byKey.entries()) {
    if (value.qty > 0) holdings.set(key, value);
  }

  return holdings;
}

function txPriceHistoryBySymbol(transactions: Tx[]): Map<string, Map<string, number>> {
  const map = new Map<string, Map<string, number>>();

  for (const tx of transactions) {
    if (tx.side !== "buy") continue;

    if (!map.has(tx.symbol)) {
      map.set(tx.symbol, new Map<string, number>());
    }

    const day = tx.date.toISOString().slice(0, 10);
    map.get(tx.symbol)!.set(day, tx.price);
  }

  return map;
}

export async function GET() {
  const session = await auth();
  const userId = session?.user?.email;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const records = await prisma.transaction.findMany({ where: { userId }, orderBy: { date: "asc" } });
  if (!records.length) {
    return NextResponse.json({ points: [] as Point[] });
  }

  let exchangeRate = 1495;
  try {
    const res = await fetch("https://dolarapi.com/v1/dolares/oficial", {
      next: { revalidate: 3600 }
    });
    if (res.ok) {
      const data = (await res.json()) as { venta: number };
      if (typeof data.venta === "number" && data.venta > 0) {
        exchangeRate = data.venta;
      }
    }
  } catch (err) {
    console.error("Error fetching official rate in performance api:", err);
  }

  const transactions: Tx[] = records.map((r: (typeof records)[number]) => ({
    assetType: r.assetType as AssetType,
    side: r.side as "buy" | "sell",
    symbol: r.symbol,
    quantity: r.quantity,
    price: r.price,
    currency: r.currency,
    date: r.date,
  }));

  const start = transactions[0].date;
  const end = new Date();
  const days = listDays(start, end);

  const stockSymbols = Array.from(
    new Set(
      transactions
        .filter((tx) => tx.assetType === "stock" || tx.assetType === "cedear")
        .map((tx) => (tx.assetType === "cedear" && !tx.symbol.endsWith(".BA") ? `${tx.symbol}.BA` : tx.symbol))
    )
  );
  const cryptoSymbols = Array.from(new Set(transactions.filter((tx) => tx.assetType === "crypto").map((tx) => tx.symbol)));

  const stockHistoryEntries = await Promise.all(stockSymbols.map(async (symbol) => [symbol, await fetchStockDaily(symbol)] as const));
  const cryptoHistoryEntries = await Promise.all(
    cryptoSymbols.map(async (symbol) => [symbol, await fetchCryptoDaily(symbol)] as const)
  );

  const historyMap = new Map<string, Map<string, number>>([...stockHistoryEntries, ...cryptoHistoryEntries]);
  const txPriceMap = txPriceHistoryBySymbol(transactions);

  const points: Point[] = days.map((day) => {
    const holdings = holdingsAtPoint(transactions, day);
    let total = 0;

    for (const [key, holding] of holdings.entries()) {
      const targetSymbol = holding.assetType === "cedear" && !holding.symbol.endsWith(".BA") ? `${holding.symbol}.BA` : holding.symbol;
      const history = historyMap.get(targetSymbol) ?? historyMap.get(holding.symbol);
      const marketPrice = history ? resolvePointPrice(day, history) : null;
      const txHistory = txPriceMap.get(holding.symbol);
      const txPrice = txHistory ? resolvePointPrice(day, txHistory) : null;
      const price = marketPrice ?? txPrice;
      if (!price) continue;

      let val = holding.qty * price;
      if (holding.assetType === "ars") {
        val = val / exchangeRate;
      } else if (holding.assetType === "cedear" && marketPrice) {
        val = val / exchangeRate;
      } else if (holding.currency === "ARS" && !marketPrice) {
        val = val / exchangeRate;
      }
      total += val;
    }

    return { label: day, value: total };
  });

  return NextResponse.json({ points: points.filter((point) => point.value > 0) });
}
