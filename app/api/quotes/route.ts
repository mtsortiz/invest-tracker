import { NextRequest, NextResponse } from "next/server";

type QuotePayload = {
  cryptoSymbols?: string[];
  stockSymbols?: string[];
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

const CACHE_TTL_MS = 45_000;

type CachedEntry = {
  value: number;
  updatedAt: number;
};

const quoteCache = new Map<string, CachedEntry>();

function sanitizeSymbols(input: unknown): string[] {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-Z0-9.-]{1,20}$/.test(s));
}

function normalizeStockSymbol(symbol: string): string {
  if (symbol.includes(".")) {
    return symbol.toLowerCase();
  }
  return `${symbol.toLowerCase()}.us`;
}

function getCachedQuote(symbol: string): number | null {
  const cached = quoteCache.get(symbol);
  if (!cached) return null;
  if (Date.now() - cached.updatedAt > CACHE_TTL_MS) return null;
  return cached.value;
}

function setCachedQuote(symbol: string, value: number): void {
  quoteCache.set(symbol, { value, updatedAt: Date.now() });
}

async function fetchCryptoQuotes(symbols: string[]): Promise<Record<string, number>> {
  if (!symbols.length) {
    return {};
  }

  const results: Record<string, number> = {};

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = getCachedQuote(`crypto:${symbol}`);
      if (cached !== null) {
        results[symbol] = cached;
        return;
      }

      try {
        const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${symbol}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error("Binance unavailable");
        }

        const data = (await res.json()) as { price?: string };
        const price = Number(data.price);
        if (Number.isFinite(price)) {
          results[symbol] = price;
          setCachedQuote(`crypto:${symbol}`, price);
          return;
        }
      } catch {
        // Fallback below.
      }

      const base = symbol.replace("USDT", "").toLowerCase();
      const coinId = CRYPTO_ID_MAP[base];
      if (!coinId) {
        return;
      }

      try {
        const cg = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd`,
          { cache: "no-store" }
        );
        if (!cg.ok) {
          return;
        }

        const data = (await cg.json()) as Record<string, { usd?: number }>;
        const price = Number(data[coinId]?.usd);
        if (Number.isFinite(price)) {
          results[symbol] = price;
          setCachedQuote(`crypto:${symbol}`, price);
        }
      } catch {
        // Ignore quote failures for this symbol.
      }
    })
  );

  return results;
}

async function fetchStockQuotes(symbols: string[]): Promise<Record<string, number>> {
  if (!symbols.length) {
    return {};
  }

  const results: Record<string, number> = {};

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = getCachedQuote(`stock:${symbol}`);
      if (cached !== null) {
        results[symbol] = cached;
        return;
      }

      try {
        const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          },
          cache: "no-store",
        });
        if (!res.ok) {
          return;
        }

        const data = (await res.json()) as {
          chart?: {
            result?: Array<{
              meta?: {
                regularMarketPrice?: number;
              };
            }>;
          };
        };

        const price = data.chart?.result?.[0]?.meta?.regularMarketPrice;
        if (typeof price === "number" && price > 0) {
          results[symbol] = price;
          setCachedQuote(`stock:${symbol}`, price);
          if (symbol.endsWith(".BA")) {
            const base = symbol.replace(/\.BA$/i, "");
            results[base] = price;
          }
        }
      } catch (err) {
        console.error(`Error fetching Yahoo quote for ${symbol}:`, err);
      }
    })
  );

  return results;
}

async function fetchExchangeRate(): Promise<number> {
  try {
    const res = await fetch("https://dolarapi.com/v1/dolares/oficial", {
      next: { revalidate: 3600 }
    });
    if (!res.ok) throw new Error("Failed to fetch official rate");
    const data = (await res.json()) as { venta: number };
    if (typeof data.venta === "number" && data.venta > 0) {
      return data.venta;
    }
  } catch (err) {
    console.error("Error fetching official rate:", err);
  }
  return 1495; // Fallback official rate
}

export async function POST(req: NextRequest) {
  let payload: QuotePayload;

  try {
    payload = (await req.json()) as QuotePayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const cryptoSymbols = sanitizeSymbols(payload.cryptoSymbols);
  const stockSymbols = sanitizeSymbols(payload.stockSymbols);

  const [cryptoQuotes, stockQuotes, exchangeRate] = await Promise.all([
    fetchCryptoQuotes(cryptoSymbols),
    fetchStockQuotes(stockSymbols),
    fetchExchangeRate(),
  ]);

  return NextResponse.json({
    quotes: { ...cryptoQuotes, ...stockQuotes },
    exchangeRate,
    updatedAt: new Date().toISOString(),
  });
}

