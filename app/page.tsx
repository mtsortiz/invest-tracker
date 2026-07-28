"use client";

import { FormEvent, MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";
import { getCedearRatio } from "@/src/lib/cedears";

type AssetType = "stock" | "crypto" | "ars" | "cedear";
type Side = "buy" | "sell";
type Theme = "light" | "dark";
type PerformanceRange = "1W" | "1M" | "1Y" | "ALL";

type AssetOption = {
  symbol: string;
  name: string;
  assetType: AssetType;
  displaySymbol: string;
  market?: string;
};

type Transaction = {
  id: string;
  assetType: AssetType;
  side: Side;
  symbol: string;
  assetName?: string;
  quantity: number;
  price: number;
  currency: string;
  date: string;
  notes: string;
};

type Holding = {
  key: string;
  assetType: AssetType;
  symbol: string;
  assetName?: string;
  quantity: number;
  totalCost: number;
  currency: string;
};

type EnrichedPosition = Holding & {
  avgCost: number;
  quote: number;
  marketValue: number;
  pnl: number;
  pnlPct: number;
};

type TransactionForm = {
  assetType: AssetType;
  side: Side;
  assetText: string;
  quantity: string;
  price: string;
  currency: string;
  date: string;
  notes: string;
};

type PerformancePoint = {
  label: string;
  value: number;
};

type ChartPoint = PerformancePoint & {
  x: number;
  y: number;
};

const REFRESH_INTERVAL_MS = 60_000;
const SEARCH_DEBOUNCE_MS = 250;
const PERFORMANCE_RANGE_KEY = "invest-tracker-performance-range";
const ALLOCATION_COLORS = [
  "#5E81AC",
  "#88C0D0",
  "#81A1C1",
  "#A3BE8C",
  "#EBCB8B",
  "#D08770",
  "#B48EAD",
  "#BF616A",
];

function toDateInputValue(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function fmtMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value || 0);
}

function fmtMoneyArs(value: number): string {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 2,
  }).format(value || 0);
}

function fmtCompactMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value || 0);
}

function fmtNumber(value: number, max = 6): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: max }).format(value || 0);
}

function formatMonthLabel(value: string): string {
  const date = parsePointDate(value);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

function parsePointDate(label: string): Date {
  const fullDate = new Date(`${label}T00:00:00Z`);
  if (!Number.isNaN(fullDate.getTime())) {
    return fullDate;
  }

  const year = Number(label.slice(0, 4));
  const month = Number(label.slice(5, 7)) - 1;
  return new Date(Date.UTC(year, month, 1));
}

function filterPerformanceByRange(points: PerformancePoint[], range: PerformanceRange): PerformancePoint[] {
  let filtered = points;
  if (range !== "ALL") {
    const now = new Date();
    const cutoff = new Date(now);

    if (range === "1W") {
      cutoff.setDate(cutoff.getDate() - 7);
    } else if (range === "1M") {
      cutoff.setMonth(cutoff.getMonth() - 1);
    } else if (range === "1Y") {
      cutoff.setFullYear(cutoff.getFullYear() - 1);
    }

    filtered = points.filter((point) => parsePointDate(point.label) >= cutoff);
  }

  if (filtered.length >= 2) {
    return filtered;
  }

  if (points.length >= 2) {
    return points.slice(-2);
  }

  if (points.length === 1) {
    const singlePoint = points[0];
    const prevDate = new Date(parsePointDate(singlePoint.label));
    prevDate.setDate(prevDate.getDate() - 1);
    const prevLabel = prevDate.toISOString().slice(0, 10);
    return [
      { label: prevLabel, value: 0 },
      singlePoint,
    ];
  }

  return points;
}

function parsePositiveNumber(value: string): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeSymbol(symbol: string, assetType: AssetType): string {
  const clean = symbol.trim().toUpperCase().replace(/\s+/g, "");
  if (assetType === "crypto") {
    if (clean.endsWith("USDT") || clean.endsWith("USD")) {
      return clean.replace(/USD$/, "USDT");
    }
    return `${clean}USDT`;
  }
  return clean;
}

function signedClass(value: number): string {
  return value >= 0 ? "positive" : "negative";
}

function polarToCartesian(cx: number, cy: number, r: number, angle: number): { x: number; y: number } {
  const radians = ((angle - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(radians),
    y: cy + r * Math.sin(radians),
  };
}

function describeDonutSlice(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const safeEndAngle = endAngle - (endAngle - startAngle >= 360 ? 0.001 : 0);
  const largeArc = safeEndAngle - startAngle > 180 ? 1 : 0;

  const startOuter = polarToCartesian(cx, cy, outerR, startAngle);
  const endOuter = polarToCartesian(cx, cy, outerR, safeEndAngle);
  const startInner = polarToCartesian(cx, cy, innerR, startAngle);
  const endInner = polarToCartesian(cx, cy, innerR, safeEndAngle);

  return [
    `M ${startOuter.x} ${startOuter.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${endOuter.x} ${endOuter.y}`,
    `L ${endInner.x} ${endInner.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${startInner.x} ${startInner.y}`,
    "Z",
  ].join(" ");
}

function getGreetingByHour(hour: number): string {
  if (hour >= 6 && hour < 13) {
    return "Good Morning";
  }

  if (hour >= 13 && hour < 20) {
    return "Good Afternoon";
  }

  return "Good Night";
}

function getOpenHoldings(transactions: Transaction[]): Holding[] {
  const map = new Map<string, Holding>();

  for (const tx of transactions) {
    const key = `${tx.assetType}:${tx.symbol}:${tx.currency}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        assetType: tx.assetType,
        symbol: tx.symbol,
        assetName: tx.assetName,
        quantity: 0,
        totalCost: 0,
        currency: tx.currency,
      });
    }

    const holding = map.get(key)!;
    if (tx.side === "buy") {
      holding.quantity += tx.quantity;
      holding.totalCost += tx.quantity * tx.price;
      if (tx.assetName) {
        holding.assetName = tx.assetName;
      }
      continue;
    }

    if (holding.quantity <= 0) {
      continue;
    }

    const avgCost = holding.totalCost / holding.quantity;
    const sellQty = Math.min(tx.quantity, holding.quantity);
    holding.quantity -= sellQty;
    holding.totalCost -= avgCost * sellQty;

    if (holding.quantity < 1e-10) {
      holding.quantity = 0;
      holding.totalCost = 0;
    }
  }

  return Array.from(map.values()).filter((h) => h.quantity > 0);
}

function getLastPriceFallback(symbol: string, currency: string, transactions: Transaction[]): number {
  const tx = [...transactions]
    .filter((t) => t.symbol === symbol && t.currency === currency)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return tx ? tx.price : 0;
}

function buildChartGeometry(points: PerformancePoint[]): {
  width: number;
  height: number;
  padding: { top: number; right: number; bottom: number; left: number };
  path: string;
  fillPath: string;
  yTicks: Array<{ value: number; y: number }>;
  xTicks: Array<{ label: string; x: number }>;
  points: ChartPoint[];
} {
  const width = 720;
  const height = 280;
  const padding = { top: 26, right: 24, bottom: 34, left: 58 };
  const innerWidth = width - padding.left - padding.right;
  const innerHeight = height - padding.top - padding.bottom;

  if (!points.length) {
    return {
      width,
      height,
      padding,
      path: "",
      fillPath: "",
      yTicks: [],
      xTicks: [],
      points: [],
    };
  }

  const values = points.map((point) => point.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const paddingValue = Math.max((rawMax - rawMin) * 0.12, rawMax * 0.06, 1);
  const min = Math.max(0, rawMin - paddingValue);
  const max = rawMax + paddingValue;
  const range = max - min || 1;
  const step = points.length === 1 ? 0 : innerWidth / (points.length - 1);

  const chartPoints = points.map((point, index) => {
    const x = padding.left + step * index;
    const normalized = (point.value - min) / range;
    const y = padding.top + (1 - normalized) * innerHeight;
    return { ...point, x, y };
  });

  const path = chartPoints
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ");

  const fillPath = `${path} L ${padding.left + innerWidth} ${padding.top + innerHeight} L ${padding.left} ${padding.top + innerHeight} Z`;

  const tickValues = Array.from({ length: 4 }, (_, index) => min + (range * index) / 3).reverse();
  const yTicks = tickValues.map((value) => ({
    value,
    y: padding.top + ((max - value) / range) * innerHeight,
  }));

  const maxTicks = Math.min(7, chartPoints.length);
  const tickStep = chartPoints.length <= maxTicks ? 1 : Math.ceil((chartPoints.length - 1) / (maxTicks - 1));

  const xTicks = chartPoints
    .map((point, index) => ({ point, index }))
    .filter(({ index }) => index === 0 || index === chartPoints.length - 1 || index % tickStep === 0)
    .map(({ point }) => ({
      label: formatMonthLabel(point.label),
      x: point.x,
    }));

  return { width, height, padding, path, fillPath, yTicks, xTicks, points: chartPoints };
}

async function fetchTransactions(): Promise<Transaction[]> {
  const res = await fetch("/api/transactions", { cache: "no-store" });
  if (!res.ok) throw new Error("No se pudieron cargar las transacciones");
  const data = (await res.json()) as { transactions?: Transaction[] };
  return Array.isArray(data.transactions) ? data.transactions : [];
}

async function createTransaction(tx: Omit<Transaction, "id">): Promise<Transaction> {
  const res = await fetch("/api/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: uid(), ...tx }),
  });
  if (!res.ok) throw new Error("No se pudo guardar la transacción");
  const data = (await res.json()) as { transaction?: Transaction };
  if (!data.transaction) throw new Error("Respuesta inválida del servidor");
  return data.transaction;
}

async function updateTransaction(tx: Transaction): Promise<Transaction> {
  const res = await fetch("/api/transactions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(tx),
  });
  if (!res.ok) throw new Error("No se pudo actualizar la transacción");
  const data = (await res.json()) as { transaction?: Transaction };
  if (!data.transaction) throw new Error("Respuesta inválida del servidor");
  return data.transaction;
}

async function deleteTransaction(id?: string): Promise<void> {
  const url = id ? `/api/transactions?id=${encodeURIComponent(id)}` : "/api/transactions";
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo borrar la transacción");
}

async function fetchQuotesFromApi(cryptoSymbols: string[], stockSymbols: string[]): Promise<{ quotes: Record<string, number>; exchangeRate: number }> {
  const res = await fetch("/api/quotes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ cryptoSymbols, stockSymbols }),
  });

  if (!res.ok) {
    throw new Error("No se pudieron actualizar cotizaciones");
  }

  const data = (await res.json()) as { quotes?: Record<string, number>; exchangeRate?: number };
  return {
    quotes: data.quotes ?? {},
    exchangeRate: data.exchangeRate ?? 1550,
  };
}

async function fetchPerformancePoints(): Promise<PerformancePoint[]> {
  const res = await fetch("/api/performance", { cache: "no-store" });
  if (!res.ok) return [];
  const data = (await res.json()) as { points?: PerformancePoint[] };
  return Array.isArray(data.points) ? data.points : [];
}

async function searchAssets(query: string, assetType: AssetType): Promise<AssetOption[]> {
  const res = await fetch(`/api/assets/search?type=${assetType}&q=${encodeURIComponent(query)}`, {
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { assets?: AssetOption[] };
  return Array.isArray(data.assets) ? data.assets : [];
}

function themeClass(theme: Theme): string {
  return theme === "dark" ? "theme-dark" : "theme-light";
}

function assetLabel(asset?: AssetOption | null): string {
  if (!asset) return "";
  return `${asset.name} (${asset.displaySymbol})`;
}

export default function Home() {
  const { data: session, status } = useSession();
  const initialTheme = useMemo<Theme>(() => {
    if (typeof window === "undefined") {
      return "light";
    }

    const savedTheme = localStorage.getItem("invest-tracker-theme") as Theme | null;
    if (savedTheme === "dark" || savedTheme === "light") {
      return savedTheme;
    }

    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    return prefersDark ? "dark" : "light";
  }, []);

  const initialPerformanceRange = useMemo<PerformanceRange>(() => {
    if (typeof window === "undefined") {
      return "1W";
    }

    const savedRange = localStorage.getItem(PERFORMANCE_RANGE_KEY) as PerformanceRange | null;
    if (savedRange === "1W" || savedRange === "1M" || savedRange === "1Y" || savedRange === "ALL") {
      return savedRange;
    }

    return "1W";
  }, []);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [quotes, setQuotes] = useState<Record<string, number>>({});
  const [exchangeRate, setExchangeRate] = useState<number>(1550);
  const [performancePoints, setPerformancePoints] = useState<PerformancePoint[]>([]);
  const [lastUpdate, setLastUpdate] = useState("Sin actualizar");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [performanceRange, setPerformanceRange] = useState<PerformanceRange>(initialPerformanceRange);
  const [greeting, setGreeting] = useState(() => getGreetingByHour(new Date().getHours()));
  const [hoveredAllocationKey, setHoveredAllocationKey] = useState<string | null>(null);
  const [allocationTooltipPos, setAllocationTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingTransactionId, setEditingTransactionId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [assetSuggestions, setAssetSuggestions] = useState<AssetOption[]>([]);
  const [assetSearching, setAssetSearching] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<AssetOption | null>(null);
  const [isSavingDrive, setIsSavingDrive] = useState(false);

  const [form, setForm] = useState<TransactionForm>({
    assetType: "stock",
    side: "buy",
    assetText: "",
    quantity: "",
    price: "",
    currency: "USD",
    date: toDateInputValue(),
    notes: "",
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("invest-tracker-theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem(PERFORMANCE_RANGE_KEY, performanceRange);
  }, [performanceRange]);

  useEffect(() => {
    const updateGreeting = () => {
      setGreeting(getGreetingByHour(new Date().getHours()));
    };

    updateGreeting();
    const timer = setInterval(updateGreeting, 60_000);

    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (status !== "authenticated") {
      return;
    }

    let mounted = true;
    fetchTransactions()
      .then((data) => {
        if (mounted) {
          setTransactions(data);
        }
      })
      .catch(() => {
        if (mounted) setErrorMessage("No se pudo cargar el historial de transacciones.");
      });

    return () => {
      mounted = false;
    };
  }, [status]);

  useEffect(() => {
    if (form.assetType === "ars") {
      setAssetSuggestions([]);
      setAssetSearching(false);
      return;
    }

    if (selectedAsset) {
      setAssetSuggestions([]);
      setAssetSearching(false);
      return;
    }

    const query = form.assetText.trim();
    if (query.length < 2) {
      setAssetSuggestions([]);
      setAssetSearching(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setAssetSearching(true);
      try {
        const results = await searchAssets(query, form.assetType);
        if (controller.signal.aborted) return;
        setAssetSuggestions(results);

      } catch {
        if (!controller.signal.aborted) setAssetSuggestions([]);
      } finally {
        if (!controller.signal.aborted) setAssetSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [form.assetText, form.assetType, selectedAsset]);

  const holdings = useMemo(() => getOpenHoldings(transactions), [transactions]);
  const holdingsSignature = useMemo(() => holdings.map((h) => `${h.assetType}:${h.symbol}:${h.currency}`).sort().join("|"), [holdings]);

  const openHoldingsForSell = useMemo(() => {
    if (!editingTransactionId) return holdings;
    const editingTx = transactions.find((t) => t.id === editingTransactionId);
    if (!editingTx) return holdings;
    const exists = holdings.some(
      (h) => h.symbol === editingTx.symbol && h.assetType === editingTx.assetType && h.currency === editingTx.currency
    );
    if (exists) return holdings;
    return [
      ...holdings,
      {
        key: `${editingTx.assetType}:${editingTx.symbol}:${editingTx.currency}`,
        assetType: editingTx.assetType,
        symbol: editingTx.symbol,
        assetName: editingTx.assetName,
        quantity: editingTx.quantity,
        totalCost: editingTx.quantity * editingTx.price,
        currency: editingTx.currency,
      },
    ];
  }, [holdings, editingTransactionId, transactions]);

  const positions = useMemo<EnrichedPosition[]>(() => {
    return holdings
      .map((h) => {
        const avgCost = h.totalCost / h.quantity;
        let quote = 0;

        if (h.assetType === "ars") {
          quote = getLastPriceFallback(h.symbol, "ARS", transactions);
        } else if (h.assetType === "cedear") {
          const baSymbol = h.symbol.endsWith(".BA") ? h.symbol : `${h.symbol}.BA`;
          const directArsQuote = quotes[baSymbol] ?? quotes[h.symbol];
          if (directArsQuote !== undefined) {
            if (h.currency === "ARS") {
              quote = directArsQuote;
            } else {
              quote = directArsQuote / exchangeRate;
            }
          } else {
            quote = getLastPriceFallback(h.symbol, h.currency, transactions);
          }
        } else {
          const usdQuote = quotes[h.symbol];
          if (usdQuote !== undefined) {
            if (h.currency === "ARS") {
              quote = usdQuote * exchangeRate;
            } else {
              quote = usdQuote;
            }
          } else {
            quote = getLastPriceFallback(h.symbol, h.currency, transactions);
          }
        }

        const marketValue = h.quantity * quote;
        const pnl = marketValue - h.totalCost;
        const pnlPct = h.totalCost > 0 ? (pnl / h.totalCost) * 100 : 0;

        return {
          ...h,
          avgCost,
          quote,
          marketValue,
          pnl,
          pnlPct,
        };
      })
      .sort((a, b) => b.marketValue - a.marketValue);
  }, [holdings, quotes, transactions, exchangeRate]);

  const totals = useMemo(() => {
    let valueUsd = 0;
    let costUsd = 0;
    let valueArs = 0;
    let costArs = 0;

    for (const p of positions) {
      if (p.currency === "ARS") {
        valueArs += p.marketValue;
        costArs += p.totalCost;
      } else {
        valueUsd += p.marketValue;
        costUsd += p.totalCost;
      }
    }

    const combinedValueUsd = valueUsd + (valueArs / exchangeRate);
    const combinedCostUsd = costUsd + (costArs / exchangeRate);
    const combinedPnlUsd = combinedValueUsd - combinedCostUsd;
    const combinedPnlPct = combinedCostUsd > 0 ? (combinedPnlUsd / combinedCostUsd) * 100 : 0;

    const pnlUsd = valueUsd - costUsd;
    const pnlUsdPct = costUsd > 0 ? (pnlUsd / costUsd) * 100 : 0;

    const pnlArs = valueArs - costArs;
    const pnlArsPct = costArs > 0 ? (pnlArs / costArs) * 100 : 0;

    return {
      valueUsd,
      costUsd,
      pnlUsd,
      pnlUsdPct,
      valueArs,
      costArs,
      pnlArs,
      pnlArsPct,
      combinedValueUsd,
      combinedCostUsd,
      combinedPnlUsd,
      combinedPnlPct,
    };
  }, [positions, exchangeRate]);

  const allocationByPosition = useMemo(() => {
    const total = positions.reduce((acc, position) => {
      const valUsd = position.currency === "ARS"
        ? position.marketValue / exchangeRate
        : position.marketValue;
      return acc + valUsd;
    }, 0);
    if (!total) return [] as Array<EnrichedPosition & { pct: number; color: string }>;

    return positions
      .map((position) => {
        const valUsd = position.currency === "ARS"
          ? position.marketValue / exchangeRate
          : position.marketValue;
        return {
          ...position,
          pct: (valUsd / total) * 100,
        };
      })
      .sort((a, b) => b.pct - a.pct)
      .map((position, index) => ({
        ...position,
        color: ALLOCATION_COLORS[index % ALLOCATION_COLORS.length],
      }));
  }, [positions, exchangeRate]);

  const allocationSegments = useMemo(() => {
    return allocationByPosition.reduce<Array<(typeof allocationByPosition)[number] & { startAngle: number; endAngle: number }>>(
      (segments, position) => {
        const startAngle = segments.length ? segments[segments.length - 1].endAngle : -90;
        const endAngle = startAngle + (position.pct / 100) * 360;
        return [...segments, { ...position, startAngle, endAngle }];
      },
      []
    );
  }, [allocationByPosition]);

  const hoveredAllocation = useMemo(
    () => allocationByPosition.find((position) => position.key === hoveredAllocationKey) ?? null,
    [allocationByPosition, hoveredAllocationKey]
  );

  const handleAllocationHover = useCallback((event: MouseEvent<SVGPathElement>, key: string) => {
    const panel = event.currentTarget.closest(".allocation-panel");
    if (!panel) {
      return;
    }

    const rect = panel.getBoundingClientRect();
    setHoveredAllocationKey(key);
    setAllocationTooltipPos({
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  }, []);

  const clearAllocationHover = useCallback(() => {
    setHoveredAllocationKey(null);
    setAllocationTooltipPos(null);
  }, []);

  const topAssets = useMemo(() => [...positions].sort((a, b) => b.pnl - a.pnl).slice(0, 3), [positions]);

  const visiblePerformancePoints = useMemo(
    () => filterPerformanceByRange(performancePoints, performanceRange),
    [performancePoints, performanceRange]
  );
  const chart = useMemo(() => buildChartGeometry(visiblePerformancePoints), [visiblePerformancePoints]);

  const refreshPerformance = useCallback(async () => {
    if (status !== "authenticated") {
      return;
    }

    try {
      const points = await fetchPerformancePoints();
      setPerformancePoints(points);
    } catch {
      setPerformancePoints([]);
    }
  }, [status]);

  const refreshQuotes = useCallback(async () => {
    if (status !== "authenticated") {
      return;
    }

    setIsRefreshing(true);
    setErrorMessage(null);
    const cryptoSymbols = holdings.filter((h) => h.assetType === "crypto").map((h) => h.symbol);
    const stockSymbols = holdings
      .filter((h) => h.assetType === "stock" || h.assetType === "cedear")
      .map((h) => (h.assetType === "cedear" && !h.symbol.endsWith(".BA") ? `${h.symbol}.BA` : h.symbol));

    try {
      const data = await fetchQuotesFromApi(cryptoSymbols, stockSymbols);
      setQuotes((prev) => ({ ...prev, ...data.quotes }));
      setExchangeRate(data.exchangeRate);
      setLastUpdate(`Actualizado: ${new Date().toLocaleTimeString("es-AR")}`);
    } catch {
      setLastUpdate(`Error de cotizaciones: ${new Date().toLocaleTimeString("es-AR")}`);
      setErrorMessage("No se pudieron actualizar las cotizaciones.");
    } finally {
      setIsRefreshing(false);
    }
  }, [holdings, status]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshPerformance();
      void refreshQuotes();
    }, 0);

    return () => {
      clearTimeout(timer);
    };
  }, [refreshPerformance, refreshQuotes]);

  useEffect(() => {
    const timer = setInterval(() => {
      void refreshQuotes();
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [holdingsSignature, refreshQuotes]);

  const canSell = (next: Omit<Transaction, "id">) => {
    if (next.side !== "sell") return true;
    const open = getOpenHoldings(transactions);
    const holding = open.find(
      (h) => h.assetType === next.assetType && h.symbol === next.symbol && h.currency === next.currency
    );
    return Boolean(holding && holding.quantity >= next.quantity);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);

    const qty = parsePositiveNumber(form.quantity);
    const px = parsePositiveNumber(form.price);

    if (!qty || !px || !form.date) {
      setErrorMessage("Completá todos los campos obligatorios con valores válidos.");
      return;
    }

    if (form.assetType !== "ars" && (!selectedAsset || selectedAsset.assetType !== form.assetType)) {
      setErrorMessage("Elegí un activo válido de la lista antes de guardar.");
      return;
    }

    if (form.assetType === "ars" && !form.assetText.trim()) {
      setErrorMessage("Ingresá el nombre del activo/inversión.");
      return;
    }

    const tx: Omit<Transaction, "id"> = {
      assetType: form.assetType,
      side: form.side,
      symbol: form.assetType === "ars"
        ? form.assetText.trim().toUpperCase().replace(/[^A-Z0-9]/g, "_")
        : normalizeSymbol(selectedAsset!.symbol, form.assetType),
      assetName: form.assetType === "ars"
        ? form.assetText.trim()
        : selectedAsset!.name,
      quantity: qty,
      price: px,
      currency: form.currency,
      date: form.date,
      notes: form.notes.trim(),
    };

    if (form.side === "sell") {
      const match = openHoldingsForSell.find(
        (h) => h.symbol === tx.symbol && h.assetType === tx.assetType && h.currency === tx.currency
      );
      if (!match || qty > match.quantity) {
        setErrorMessage(`No podés vender más de la cantidad disponible (${match ? match.quantity : 0}).`);
        return;
      }
    }

    setIsSavingDrive(true);
    try {
      if (editingTransactionId) {
        const updated = await updateTransaction({ id: editingTransactionId, ...tx });
        setTransactions((prev) => prev.map((transaction) => (transaction.id === editingTransactionId ? updated : transaction)));
      } else {
        const saved = await createTransaction(tx);
        setTransactions((prev) => [...prev, saved]);
      }

      setForm({
        assetType: "stock",
        side: "buy",
        assetText: "",
        quantity: "",
        price: "",
        currency: "USD",
        date: toDateInputValue(),
        notes: "",
      });
      setEditingTransactionId(null);
      setSelectedAsset(null);
      setAssetSuggestions([]);
      setIsFormOpen(false);
      await refreshQuotes();
    } catch {
      setErrorMessage(editingTransactionId ? "No se pudo actualizar la transacción." : "No se pudo guardar la transacción.");
    } finally {
      setIsSavingDrive(false);
    }
  };

  const handleStartEdit = (tx: Transaction) => {
    setEditingTransactionId(tx.id);
    const option: AssetOption = {
      symbol: tx.symbol,
      displaySymbol: tx.symbol.replace(/USDT$/i, ""),
      name: tx.assetName || tx.symbol,
      assetType: tx.assetType,
    };
    setSelectedAsset(option);
    setAssetSuggestions([]);
    setForm({
      assetType: tx.assetType,
      side: tx.side,
      assetText: tx.assetType === "ars" ? (tx.assetName || tx.symbol) : assetLabel(option),
      quantity: String(tx.quantity),
      price: String(tx.price),
      currency: tx.currency || "USD",
      date: tx.date,
      notes: tx.notes,
    });
    setIsFormOpen(true);
  };

  const handleDelete = async (id: string) => {
    setIsSavingDrive(true);
    try {
      await deleteTransaction(id);
      setTransactions((prev) => prev.filter((tx) => tx.id !== id));
      await refreshQuotes();
    } catch {
      setErrorMessage("No se pudo eliminar la transacción.");
    } finally {
      setIsSavingDrive(false);
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm("¿Seguro que querés borrar todas las transacciones?")) {
      return;
    }

    setIsSavingDrive(true);
    try {
      await deleteTransaction();
      setTransactions([]);
      setQuotes({});
      setLastUpdate("Sin actualizar");
    } catch {
      setErrorMessage("No se pudo vaciar el portfolio.");
    } finally {
      setIsSavingDrive(false);
    }
  };

  const totalPositions = positions.length;
  const totalAssets = positions.reduce((acc, p) => acc + p.quantity, 0);
  const monthReturn = totals.combinedCostUsd > 0 ? (totals.combinedPnlUsd / totals.combinedCostUsd) * 100 : 0;
  const assetSearchEmpty =
    !selectedAsset && !assetSearching && form.assetText.trim().length >= 2 && assetSuggestions.length === 0;
  const selectedLabel = assetLabel(selectedAsset);
  const userDisplayName = session?.user?.name?.trim() || "Lagom Invest";
  const userInitial = userDisplayName.slice(0, 1).toUpperCase() || "L";

  const selectedHolding = useMemo(() => {
    if (form.side !== "sell" || !selectedAsset) return null;
    return openHoldingsForSell.find(
      (h) => h.symbol === selectedAsset.symbol && h.assetType === selectedAsset.assetType && h.currency === form.currency
    );
  }, [form.side, selectedAsset, form.currency, openHoldingsForSell]);

  if (status === "loading") {
    return (
      <div className={`app-shell ${themeClass(theme)} sidebar-collapsed`}>
        <main className="main-shell" id="dashboard">
          <section className="hero-card">
            <div className="hero-copy">
              <div className="eyebrow">AUTHENTICATION</div>
              <div className="hero-value">Loading session...</div>
            </div>
          </section>
        </main>
      </div>
    );
  }

  if (status === "unauthenticated") {
    return (
      <div className={`app-shell ${themeClass(theme)} sidebar-collapsed`}>
        <main className="main-shell" id="dashboard">
          <section className="hero-card">
            <div className="hero-copy">
              <div className="eyebrow">LAGOM INVEST</div>
              <div className="hero-value">Sign In</div>
              <p className="hero-text">
                Iniciá sesión con Google para acceder a tu portfolio. Cada usuario tiene datos aislados y mostramos una
                guía para vincular Google Drive como almacenamiento personal.
              </p>
            </div>
            <div className="hero-actions">
              <button className="primary-btn" type="button" onClick={() => void signIn("google")}>
                Continue with Google
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className={`app-shell ${themeClass(theme)} ${isSidebarExpanded ? "sidebar-open" : "sidebar-collapsed"}`}>
      <aside className="sidebar">
        <div className="sidebar-head">
          <div className="brand-block">
            <div className="brand-mark">{userInitial}</div>
            <div className="brand-text">
              <div className="brand-name">{userDisplayName}</div>
              <div className="brand-subtitle">Wealth Management</div>
            </div>
          </div>
        </div>

        <button
          className="new-investment-btn"
          onClick={() => {
            setEditingTransactionId(null);
            setSelectedAsset(null);
            setAssetSuggestions([]);
            setForm({
              assetType: "stock",
              side: "buy",
              assetText: "",
              quantity: "",
              price: "",
              currency: "USD",
              date: toDateInputValue(),
              notes: "",
            });
            setIsFormOpen(true);
          }}
        >
          + New Investment
        </button>

        <nav className="side-nav">
          <button className="side-link side-theme-toggle" type="button" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
            {theme === "light" ? "Dark Theme" : "Light Theme"}
          </button>
        </nav>

        <div className="sidebar-footer">
          <a href="#support">Support</a>
          <button className="sidebar-logout" type="button" onClick={() => void signOut({ callbackUrl: "/" })}>
            Log out
          </button>
        </div>
      </aside>

      <main className="main-shell" id="dashboard">
        <header className="top-header">
          <button className="menu-toggle" type="button" onClick={() => setIsSidebarExpanded((prev) => !prev)}>
            <span aria-hidden="true" className="menu-toggle-icon">
              {isSidebarExpanded ? "◧" : "☰"}
            </span>
            <span className="sr-only">{isSidebarExpanded ? "Collapse menu" : "Expand menu"}</span>
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", marginLeft: "auto" }}>
            {session && (
              <div className={`drive-sync-status ${isSavingDrive ? "is-syncing" : ""}`} title={isSavingDrive ? "Sincronizando con Google Drive..." : "Respaldo en Google Drive al día"}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="cloud-icon">
                  <path d="M17.5 19A3.5 3.5 0 0 0 21 15.5c0-2.79-2.54-4.5-5-4.5-.48 0-.96.06-1.41.17A5.5 5.5 0 0 0 5 13c0 .34.03.68.09 1.01A4.5 4.5 0 0 0 6.5 22h11" />
                </svg>
                <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--muted)" }}>
                  {isSavingDrive ? "Guardando..." : "Nube"}
                </span>
                {isSavingDrive ? (
                  <span className="sync-spinner"></span>
                ) : (
                  <span className="sync-dot"></span>
                )}
              </div>
            )}
            <div className="top-greeting" aria-live="polite">
              {greeting}
            </div>
          </div>
        </header>

        <section className="hero-card">
          <div className="hero-copy">
            <div className="eyebrow">TOTAL PORTFOLIO VALUE (CONSOLIDATED)</div>
            <div className="hero-value">{fmtMoney(totals.combinedValueUsd)}</div>
            <div style={{ display: "flex", gap: "20px", marginTop: "4px", marginBottom: "12px", flexWrap: "wrap" }}>
              <div style={{ fontSize: "1.05rem" }}>USD Port: <strong style={{ color: "var(--text)" }}>{fmtMoney(totals.valueUsd)}</strong></div>
              <div style={{ fontSize: "1.05rem" }}>ARS Port: <strong style={{ color: "var(--text)" }}>{fmtMoneyArs(totals.valueArs)}</strong></div>
            </div>
            <div className={`hero-badge ${signedClass(monthReturn)}`}>
              {monthReturn >= 0 ? "+" : ""}
              {fmtNumber(monthReturn, 2)}% Return
            </div>
            <p className="hero-text">
              Portfolio positions update from live market data. ARS investments are converted to USD at the current rate ({fmtMoneyArs(exchangeRate)}).
            </p>
          </div>
          <div className="hero-actions">
            <button
              className="primary-btn"
              type="button"
              onClick={() => {
                setEditingTransactionId(null);
                setSelectedAsset(null);
                setAssetSuggestions([]);
                setForm((prev) => ({ ...prev, assetText: "", side: "buy", currency: prev.assetType === "ars" ? "ARS" : "USD" }));
                setIsFormOpen(true);
              }}
            >
              Add Transaction
            </button>
          </div>
        </section>

        {errorMessage ? <div className="status-bar error">{errorMessage}</div> : null}
        <div className="status-bar">{lastUpdate}</div>

        <section className="metrics-row">
          <div className="metric-card soft">
            <div className="metric-label">Capital Invested</div>
            <div className="metric-value" style={{ fontSize: "1.45rem" }}>
              {fmtMoney(totals.costUsd)} <span style={{ fontSize: "0.8rem", color: "var(--muted)", fontWeight: "normal" }}>USD</span>
            </div>
            <div className="metric-value" style={{ fontSize: "1.45rem", marginTop: "4px" }}>
              {fmtMoneyArs(totals.costArs)} <span style={{ fontSize: "0.8rem", color: "var(--muted)", fontWeight: "normal" }}>ARS</span>
            </div>
            <div className="metric-meta">Total cost basis by currency</div>
          </div>
          <div className="metric-card soft">
            <div className="metric-label">Unrealized PnL</div>
            <div className={`metric-value ${signedClass(totals.pnlUsd)}`} style={{ fontSize: "1.45rem" }}>
              {totals.pnlUsd >= 0 ? "+" : ""}{fmtMoney(totals.pnlUsd)} <span style={{ fontSize: "0.8rem", color: "var(--muted)", fontWeight: "normal" }}>USD</span>
            </div>
            <div className={`metric-value ${signedClass(totals.pnlArs)}`} style={{ fontSize: "1.45rem", marginTop: "4px" }}>
              {totals.pnlArs >= 0 ? "+" : ""}{fmtMoneyArs(totals.pnlArs)} <span style={{ fontSize: "0.8rem", color: "var(--muted)", fontWeight: "normal" }}>ARS</span>
            </div>
            <div className="metric-meta">Gains or losses by currency</div>
          </div>
          <div className="metric-card soft">
            <div className="metric-label">Holdings</div>
            <div className="metric-value">{totalPositions}</div>
            <div className="metric-meta">Open positions tracked</div>
          </div>
          <div className="metric-card soft">
            <div className="metric-label">Assets</div>
            <div className="metric-value">{fmtNumber(totalAssets, 2)}</div>
            <div className="metric-meta">Total quantity across positions</div>
          </div>
        </section>

        <section className="dashboard-grid">
          <article className="panel performance-panel">
            <div className="panel-head">
              <div>
                <h2>Performance</h2>
                <p>Daily progression of the portfolio with market history and position changes.</p>
              </div>
              <div className="time-filters">
                {(["1W", "1M", "1Y", "ALL"] as const).map((range) => (
                  <button
                    key={range}
                    type="button"
                    className={`filter-pill ${performanceRange === range ? "active" : ""}`}
                    onClick={() => setPerformanceRange(range)}
                  >
                    {range}
                  </button>
                ))}
              </div>
            </div>

            <div className="chart-wrap">
              {chart.points.length ? (
                <svg viewBox={`0 0 ${chart.width} ${chart.height}`} className="line-chart" preserveAspectRatio="xMidYMid meet">
                  <defs>
                    <linearGradient id="areaGradient" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.32" />
                      <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  {chart.yTicks.map((tick) => (
                    <g key={tick.value}>
                      <line
                        x1={chart.padding.left}
                        x2={chart.width - chart.padding.right}
                        y1={tick.y}
                        y2={tick.y}
                        stroke="var(--line)"
                        strokeDasharray="4 6"
                      />
                      <text x="12" y={tick.y + 4} className="axis-label">
                        {fmtCompactMoney(tick.value)}
                      </text>
                    </g>
                  ))}
                  <path d={chart.fillPath} fill="url(#areaGradient)" />
                  <path d={chart.path} fill="none" stroke="var(--ink)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
                  {chart.points.map((point) => (
                    <circle
                      key={`${point.label}-${point.value}`}
                      cx={point.x}
                      cy={point.y}
                      r="4.5"
                      fill="var(--surface-strong)"
                      stroke="var(--accent)"
                      strokeWidth="2"
                    />
                  ))}
                  {chart.xTicks.map((tick) => (
                    <text key={tick.label} x={tick.x} y={chart.height - 10} textAnchor="middle" className="axis-label">
                      {tick.label}
                    </text>
                  ))}
                </svg>
              ) : (
                <div className="empty-chart">
                  Add transactions to render the historical performance curve.
                </div>
              )}
            </div>
          </article>

          <article className="panel allocation-panel">
            <div className="panel-head compact">
              <h2>Allocation</h2>
            </div>
            {hoveredAllocation && allocationTooltipPos ? (
              <div
                className="allocation-tooltip"
                role="status"
                aria-live="polite"
                style={{ left: allocationTooltipPos.x, top: allocationTooltipPos.y }}
              >
                {hoveredAllocation.symbol} · {fmtNumber(hoveredAllocation.pct, 1)}%
              </div>
            ) : null}
            <div className="donut-wrap" onMouseLeave={clearAllocationHover}>
              <div className="donut">
                <svg className="donut-chart" viewBox="0 0 188 188" role="img" aria-label="Allocation donut chart">
                  {allocationSegments.length ? (
                    allocationSegments.map((segment) => (
                      <path
                        key={segment.key}
                        d={describeDonutSlice(94, 94, 94, 66, segment.startAngle, segment.endAngle)}
                        fill={segment.color}
                        className={`donut-segment ${hoveredAllocationKey === segment.key ? "is-active" : ""}`}
                        onMouseEnter={(event) => handleAllocationHover(event, segment.key)}
                        onMouseMove={(event) => handleAllocationHover(event, segment.key)}
                        onMouseLeave={clearAllocationHover}
                      >
                        <title>
                          {segment.symbol} · {fmtNumber(segment.pct, 1)}%
                        </title>
                      </path>
                    ))
                  ) : (
                    <circle cx="94" cy="94" r="94" fill="var(--line)" />
                  )}
                </svg>
                <div className="donut-inner">
                  <strong>{totalPositions || 0}</strong>
                  <span>Assets</span>
                </div>
              </div>
            </div>
            <div className="legend-list">
              {allocationByPosition.length ? (
                allocationByPosition.map((position) => (
                  <div key={position.key}>
                    <span className="legend-dot" style={{ background: position.color }} />
                    {position.assetName ?? position.symbol}
                    <strong>{fmtNumber(position.pct, 1)}%</strong>
                  </div>
                ))
              ) : (
                <div>
                  <span className="legend-dot" />
                  No positions
                  <strong>0%</strong>
                </div>
              )}
            </div>
          </article>

          <article className="panel top-performers-panel">
            <div className="panel-head">
              <div>
                <h2>Top Performers</h2>
              </div>
              <a href="#portfolio">View All</a>
            </div>
            <div className="performer-list">
              {topAssets.length ? (
                topAssets.map((position) => (
                  <div className="performer-row" key={position.key}>
                    <div className="asset-badge">{(position.assetName ?? position.symbol).slice(0, 2).toUpperCase()}</div>
                    <div className="performer-copy">
                      <div className="performer-name">{position.assetName ?? position.symbol}</div>
                      <div className="performer-sub">{position.symbol}</div>
                    </div>
                    <div className="performer-values">
                      <div>{position.currency === "ARS" ? fmtMoneyArs(position.marketValue) : fmtMoney(position.marketValue)}</div>
                      <div className={signedClass(position.pnlPct)}>
                        {position.pnlPct >= 0 ? "+" : ""}
                        {fmtNumber(position.pnlPct, 2)}%
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="empty-state">Add positions to see the strongest performers.</div>
              )}
            </div>
          </article>

          <article className="panel insight-panel">
            <div className="insight-badge">Insight</div>
            <h3>Steady Growth</h3>
            <p>
              Your portfolio is updated from live quotes and the allocation stays visible across equities and crypto.
              Use the add transaction flow to record buys and sells.
            </p>
          </article>
        </section>

        <section className="portfolio-section" id="portfolio">
          <div className="section-title-row">
            <div>
              <h2>Portfolio Positions</h2>
              <p>Live market value and daily variation updated from the server API.</p>
            </div>
            <div className="section-actions">
              <button className="small-action" type="button" onClick={() => void refreshQuotes()} disabled={isRefreshing}>
                {isRefreshing ? "Refreshing..." : "Refresh quotes"}
              </button>
              <button
                className="small-action primary"
                type="button"
                onClick={() => {
                  setEditingTransactionId(null);
                  setSelectedAsset(null);
                  setAssetSuggestions([]);
                  setForm({
                    assetType: "stock",
                    side: "buy",
                    assetText: "",
                    quantity: "",
                    price: "",
                    currency: "USD",
                    date: toDateInputValue(),
                    notes: "",
                  });
                  setIsFormOpen(true);
                }}
              >
                + New Investment
              </button>
            </div>
          </div>

          <div className="positions-grid">
            {positions.length ? (
              positions.map((position) => (
                <article className="position-card" key={position.key}>
                  <div className="position-top">
                    <div>
                      <div className="position-symbol">{position.assetName ?? position.symbol}</div>
                      <div className="position-type">{position.symbol}</div>
                    </div>
                    <div className={`position-chip ${signedClass(position.pnlPct)}`}>
                      {position.pnlPct >= 0 ? "+" : ""}
                      {fmtNumber(position.pnlPct, 2)}%
                    </div>
                  </div>
                  <div className="position-price">{position.currency === "ARS" ? fmtMoneyArs(position.quote) : fmtMoney(position.quote)}</div>
                  <div className="position-meta">Avg cost {position.currency === "ARS" ? fmtMoneyArs(position.avgCost) : fmtMoney(position.avgCost)}</div>
                  <div className="position-footer">
                    <span>{fmtNumber(position.quantity, 4)} units</span>
                    <strong>{position.currency === "ARS" ? fmtMoneyArs(position.marketValue) : fmtMoney(position.marketValue)}</strong>
                  </div>
                  <div className={`position-pnl ${signedClass(position.pnl)}`}>{position.currency === "ARS" ? fmtMoneyArs(position.pnl) : fmtMoney(position.pnl)}</div>
                </article>
              ))
            ) : (
              <div className="empty-positions">
                No open positions yet. Create a buy transaction to start tracking prices in real time.
              </div>
            )}
          </div>
        </section>

        <section className="history-section" id="analysis">
          <div className="section-title-row compact-bottom">
            <div>
              <h2>History</h2>
              <p>A chronological ledger of your portfolio activity.</p>
            </div>
            <button className="small-action danger" type="button" onClick={() => void handleClearAll()}>
              Clear all
            </button>
          </div>

          <div className="history-list">
            {transactions.length ? (
              [...transactions]
                .sort((a, b) => (a.date < b.date ? 1 : -1))
                .map((tx) => (
                  <article className="history-item" key={tx.id}>
                    <div className={`history-icon ${tx.side}`}>{tx.side === "buy" ? "↓" : "↑"}</div>
                    <div className="history-copy">
                      <div className="history-title">{tx.assetName ?? tx.symbol}</div>
                      <div className="history-sub">
                        {tx.symbol} · {tx.assetType === "crypto" ? "Crypto" : tx.assetType === "ars" ? "Pesos (ARS)" : tx.assetType === "cedear" ? "CEDEAR" : `Equity (${tx.currency})`} · {tx.date} · {tx.notes || "No notes"}
                      </div>
                    </div>
                    <div className="history-meta">
                      <span className={`chip ${tx.side}`}>{tx.side === "buy" ? "BUY" : "SELL"}</span>
                      <strong>{tx.currency === "ARS" ? fmtMoneyArs(tx.quantity * tx.price) : fmtMoney(tx.quantity * tx.price)}</strong>
                      <button className="mini-delete" type="button" onClick={() => handleStartEdit(tx)}>
                        Edit
                      </button>
                      <button className="mini-delete" type="button" onClick={() => void handleDelete(tx.id)}>
                        Delete
                      </button>
                    </div>
                  </article>
                ))
            ) : (
              <div className="empty-positions">No transactions yet.</div>
            )}
          </div>
        </section>
      </main>

      {isFormOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => {
            setEditingTransactionId(null);
            setIsFormOpen(false);
          }}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="Add transaction"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <div className="modal-kicker">{editingTransactionId ? "Edit Transaction" : "Add Transaction"}</div>
                <h3>{editingTransactionId ? "Update Trade" : "Record Trade"}</h3>
              </div>
              <button
                className="modal-close"
                type="button"
                onClick={() => {
                  setEditingTransactionId(null);
                  setIsFormOpen(false);
                }}
              >
                ✕
              </button>
            </div>

            <form className="trade-form" onSubmit={handleSubmit}>
              <div className="segmented-control">
                <button
                  type="button"
                  className={form.side === "buy" ? "segment active" : "segment"}
                  onClick={() => {
                    setForm((prev) => ({ ...prev, side: "buy", assetText: "" }));
                    setSelectedAsset(null);
                  }}
                >
                  Buy
                </button>
                <button
                  type="button"
                  className={form.side === "sell" ? "segment active" : "segment"}
                  onClick={() => {
                    setForm((prev) => ({ ...prev, side: "sell", assetText: "" }));
                    setSelectedAsset(null);
                  }}
                >
                  Sell
                </button>
              </div>

              <div className="grid-3">
                <label>
                  Asset Type
                  <select
                    value={form.assetType}
                    disabled={form.side === "sell"}
                    onChange={(e) => {
                      const nextType = e.target.value as AssetType;
                      setForm((prev) => ({
                        ...prev,
                        assetType: nextType,
                        assetText: "",
                        currency: nextType === "ars" ? "ARS" : nextType === "cedear" ? "ARS" : "USD",
                      }));
                      setSelectedAsset(null);
                      setAssetSuggestions([]);
                    }}
                  >
                    <option value="stock">Stock / ETF</option>
                    <option value="cedear">CEDEAR</option>
                    <option value="crypto">Crypto</option>
                    <option value="ars">Pesos Argentinos (ARS)</option>
                  </select>
                </label>
                <label>
                  Currency
                  <select
                    value={form.currency}
                    onChange={(e) => setForm((prev) => ({ ...prev, currency: e.target.value }))}
                    disabled={form.assetType === "ars" || form.side === "sell"}
                  >
                    <option value="USD">USD</option>
                    <option value="ARS">ARS</option>
                  </select>
                </label>
                <label>
                  Transaction Date
                  <input value={form.date} onChange={(e) => setForm((prev) => ({ ...prev, date: e.target.value }))} type="date" />
                </label>
              </div>

              {form.side === "sell" ? (
                <label>
                  Choose Asset to Sell (Seleccioná el activo a vender)
                  <select
                    value={selectedAsset ? `${selectedAsset.symbol}:${selectedAsset.assetType}:${form.currency}` : ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setSelectedAsset(null);
                        setForm((prev) => ({ ...prev, assetText: "" }));
                        return;
                      }
                      const [symbol, assetType, currency] = val.split(":");
                      const h = openHoldingsForSell.find(
                        (x) => x.symbol === symbol && x.assetType === assetType && x.currency === currency
                      );
                      if (h) {
                        const opt: AssetOption = {
                          symbol: h.symbol,
                          displaySymbol: h.symbol.replace(/USDT$/i, ""),
                          name: h.assetName || h.symbol,
                          assetType: h.assetType as any,
                        };
                        setSelectedAsset(opt);
                        setForm((prev) => ({
                          ...prev,
                          assetText: h.assetName || h.symbol,
                          assetType: h.assetType,
                          currency: h.currency,
                        }));
                      }
                    }}
                  >
                    <option value="">-- Seleccionar activo de tu portafolio --</option>
                    {openHoldingsForSell.map((h) => (
                      <option key={h.key} value={`${h.symbol}:${h.assetType}:${h.currency}`}>
                        {h.assetName || h.symbol} ({h.symbol}) — Dispo: {h.quantity} [{h.currency}]
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <label className="asset-search-field">
                    {form.assetType === "ars" ? "Investment Name (Nombre del Activo/Fondo)" : form.assetType === "cedear" ? "CEDEAR Name or Ticker" : "Asset Name or Ticker"}
                    <input
                      value={form.assetText}
                      onChange={(e) => {
                        setForm((prev) => ({ ...prev, assetText: e.target.value }));
                        setSelectedAsset(null);
                      }}
                      placeholder={form.assetType === "crypto" ? "Bitcoin or BTC" : form.assetType === "ars" ? "e.g. Plazo Fijo Galicia, FCI Galileo" : form.assetType === "cedear" ? "Apple Inc., MELI or AAPL" : "Apple Inc. or AAPL"}
                      autoComplete="off"
                    />

                    {assetSearching ? <div className="asset-help">Searching valid assets...</div> : null}

                    {assetSuggestions.length ? (
                      <div className="asset-dropdown" role="listbox" aria-label="Asset suggestions">
                        {assetSuggestions.map((asset) => (
                          <button
                            key={`${asset.assetType}:${asset.symbol}`}
                            type="button"
                            className="asset-option"
                            onClick={() => {
                              setSelectedAsset(asset);
                              setForm((prev) => ({ ...prev, assetText: assetLabel(asset) }));
                              setAssetSuggestions([]);
                            }}
                          >
                            <div>
                              <strong>{asset.name}</strong>
                              <span>{asset.market ? `${asset.market} · ` : ""}{asset.displaySymbol}</span>
                            </div>
                            <small>{asset.assetType === "crypto" ? "Crypto" : asset.assetType === "cedear" ? "CEDEAR" : "Stock / ETF"}</small>
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {assetSearchEmpty ? <div className="asset-help danger">No valid asset found for that name or ticker.</div> : null}
                  </label>

                  {selectedAsset && form.assetType !== "ars" ? <div className="selected-asset">Selected: {selectedLabel} {form.assetType === "cedear" ? `(Ratio ${getCedearRatio(selectedAsset.symbol)}:1)` : ""}</div> : null}
                </>
              )}

              {form.side === "sell" && openHoldingsForSell.length === 0 ? (
                <div className="asset-help danger">No tenés activos abiertos en tu portafolio para vender.</div>
              ) : null}

              <div className="grid-2">
                <label>
                  Quantity {selectedHolding ? `(Max: ${selectedHolding.quantity})` : ""}
                  <input
                    value={form.quantity}
                    onChange={(e) => setForm((prev) => ({ ...prev, quantity: e.target.value }))}
                    type="number"
                    min="0"
                    max={selectedHolding ? selectedHolding.quantity : undefined}
                    step="any"
                  />
                </label>
                <label>
                  Price per Unit
                  <input
                    value={form.price}
                    onChange={(e) => setForm((prev) => ({ ...prev, price: e.target.value }))}
                    type="number"
                    min="0"
                    step="any"
                  />
                </label>
              </div>

              <label>
                Notes
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                  rows={3}
                  placeholder="Optional notes about the trade"
                />
              </label>

              <div className="modal-actions">
                <button
                  type="button"
                  className="modal-secondary"
                  onClick={() => {
                    setEditingTransactionId(null);
                    setIsFormOpen(false);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="modal-primary">
                  {editingTransactionId ? "Save Changes" : "Confirm Transaction"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
