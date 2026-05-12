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
        const normalized = normalizeStockSymbol(symbol);
        const res = await fetch(`https://stooq.com/q/l/?s=${normalized}&f=sd2t2ohlcv&h&e=csv`, {
          cache: "no-store",
        });
        if (!res.ok) {
          return;
        }

        const text = (await res.text()).trim();
        const lines = text.split(/\r?\n/);
        if (lines.length < 2) {
          return;
        }

        const cols = lines[1].split(",");
        const close = Number(cols[6]);
        if (Number.isFinite(close) && close > 0) {
          results[symbol] = close;
          setCachedQuote(`stock:${symbol}`, close);
        }
      } catch {
        // Ignore quote failures for this symbol.
      }
    })
  );

  return results;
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

  const [cryptoQuotes, stockQuotes] = await Promise.all([
    fetchCryptoQuotes(cryptoSymbols),
    fetchStockQuotes(stockSymbols),
  ]);

  return NextResponse.json({
    quotes: { ...cryptoQuotes, ...stockQuotes },
    updatedAt: new Date().toISOString(),
  });
}
