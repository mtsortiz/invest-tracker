import { NextResponse } from "next/server";
import { prisma } from "@/src/lib/prisma";
import { auth } from "@/auth";

type AssetType = "stock" | "crypto";

type Tx = {
  assetType: AssetType;
  side: "buy" | "sell";
  symbol: string;
  quantity: number;
  price: number;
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
  const normalized = normalizeStockSymbol(symbol);
  const map = new Map<string, number>();

  try {
    const res = await fetch(`https://stooq.com/q/d/l/?s=${normalized}&i=d`, { cache: "no-store" });
    if (!res.ok) return map;
    const text = (await res.text()).trim();
    const lines = text.split(/\r?\n/);

    for (const line of lines.slice(1)) {
      const cols = line.split(",");
      if (cols.length < 5) continue;
      const key = cols[0]?.slice(0, 10);
      const close = Number(cols[4]);
      if (!key || !Number.isFinite(close) || close <= 0) continue;
      map.set(key, close);
    }
  } catch {
    return map;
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

function holdingsAtPoint(transactions: Tx[], point: string): Map<string, { assetType: AssetType; qty: number }> {
  const [year, month, day] = point.split("-").map(Number);
  const pointEnd = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  const bySymbol = new Map<string, { assetType: AssetType; qty: number }>();

  for (const tx of transactions) {
    if (tx.date > pointEnd) continue;
    const key = tx.symbol;
    const current = bySymbol.get(key) ?? { assetType: tx.assetType, qty: 0 };

    if (tx.side === "buy") {
      current.qty += tx.quantity;
    } else {
      const sellQty = Math.min(tx.quantity, current.qty);
      current.qty -= sellQty;
      if (current.qty < 1e-10) current.qty = 0;
    }

    current.assetType = tx.assetType;
    bySymbol.set(key, current);
  }

  const holdings = new Map<string, { assetType: AssetType; qty: number }>();
  for (const [symbol, value] of bySymbol.entries()) {
    if (value.qty > 0) holdings.set(symbol, { assetType: value.assetType, qty: value.qty });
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

  const transactions: Tx[] = records.map((r: (typeof records)[number]) => ({
    assetType: r.assetType as AssetType,
    side: r.side as "buy" | "sell",
    symbol: r.symbol,
    quantity: r.quantity,
    price: r.price,
    date: r.date,
  }));

  const start = transactions[0].date;
  const end = new Date();
  const days = listDays(start, end);

  const stockSymbols = Array.from(new Set(transactions.filter((tx) => tx.assetType === "stock").map((tx) => tx.symbol)));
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

    for (const [symbol, holding] of holdings.entries()) {
      const history = historyMap.get(symbol);
      const marketPrice = history ? resolvePointPrice(day, history) : null;
      const txHistory = txPriceMap.get(symbol);
      const txPrice = txHistory ? resolvePointPrice(day, txHistory) : null;
      const price = marketPrice ?? txPrice;
      if (!price) continue;
      total += holding.qty * price;
    }

    return { label: day, value: total };
  });

  return NextResponse.json({ points: points.filter((point) => point.value > 0) });
}
