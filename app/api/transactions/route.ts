import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/src/lib/prisma";
import { auth } from "@/auth";

export const runtime = "nodejs";

type AssetType = "stock" | "crypto";
type Side = "buy" | "sell";

type TransactionInput = {
  id?: string;
  assetType?: string;
  side?: string;
  symbol?: string;
  assetName?: string;
  quantity?: number;
  price?: number;
  date?: string;
  notes?: string;
};

function isAssetType(value: string | undefined): value is AssetType {
  return value === "stock" || value === "crypto";
}

function isSide(value: string | undefined): value is Side {
  return value === "buy" || value === "sell";
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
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

function validateTransaction(payload: TransactionInput, requireId = false) {
  const assetType = payload.assetType;
  const side = payload.side;
  const quantity = payload.quantity;
  const price = payload.price;
  const rawSymbol = payload.symbol;
  const parsedDate = parseDate(payload.date);

  if (!isAssetType(assetType) || !isSide(side) || !rawSymbol || !parsedDate) {
    return null;
  }

  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }

  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
    return null;
  }

  if (requireId && (!payload.id || typeof payload.id !== "string")) {
    return null;
  }

  return {
    id: payload.id,
    assetType,
    side,
    symbol: normalizeSymbol(rawSymbol, assetType),
    assetName: payload.assetName?.trim() || null,
    quantity,
    price,
    date: parsedDate,
    notes: payload.notes?.trim() || "",
  };
}

function toDto(transaction: {
  id: string;
  assetType: string;
  side: string;
  symbol: string;
  assetName: string | null;
  quantity: number;
  price: number;
  date: Date;
  notes: string;
}) {
  return {
    id: transaction.id,
    assetType: transaction.assetType,
    side: transaction.side,
    symbol: transaction.symbol,
    assetName: transaction.assetName ?? undefined,
    quantity: transaction.quantity,
    price: transaction.price,
    date: transaction.date.toISOString().slice(0, 10),
    notes: transaction.notes,
  };
}

async function requireUserId() {
  const session = await auth();
  const userId = session?.user?.email;
  if (!userId) {
    return null;
  }

  return userId;
}

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const transactions = await prisma.transaction.findMany({
    where: { userId },
    orderBy: { date: "asc" },
  });

  return NextResponse.json({
    transactions: transactions.map(toDto),
  });
}

export async function POST(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: TransactionInput;
  try {
    payload = (await req.json()) as TransactionInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = validateTransaction(payload);
  if (!parsed) {
    return NextResponse.json({ error: "Invalid transaction payload" }, { status: 400 });
  }

  const created = await prisma.transaction.create({
    data: {
      id: parsed.id && parsed.id.length > 0 ? parsed.id : crypto.randomUUID(),
      userId,
      assetType: parsed.assetType,
      side: parsed.side,
      symbol: parsed.symbol,
      assetName: parsed.assetName,
      quantity: parsed.quantity,
      price: parsed.price,
      date: parsed.date,
      notes: parsed.notes,
    },
  });

  return NextResponse.json({ transaction: toDto(created) }, { status: 201 });
}

export async function PUT(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: TransactionInput;
  try {
    payload = (await req.json()) as TransactionInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = validateTransaction(payload, true);
  if (!parsed || !parsed.id) {
    return NextResponse.json({ error: "Invalid transaction payload" }, { status: 400 });
  }

  const existing = await prisma.transaction.findUnique({ where: { id: parsed.id } });
  if (!existing) {
    return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
  }

  if (existing.userId !== userId) {
    return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
  }

  const updated = await prisma.transaction.update({
    where: { id: parsed.id },
    data: {
      assetType: parsed.assetType,
      side: parsed.side,
      symbol: parsed.symbol,
      assetName: parsed.assetName,
      quantity: parsed.quantity,
      price: parsed.price,
      date: parsed.date,
      notes: parsed.notes,
    },
  });

  return NextResponse.json({ transaction: toDto(updated) });
}

export async function DELETE(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const id = req.nextUrl.searchParams.get("id");

  if (!id) {
    await prisma.transaction.deleteMany({ where: { userId } });
    return NextResponse.json({ ok: true, transactions: [] });
  }

  await prisma.transaction.deleteMany({ where: { id, userId } });

  const transactions = await prisma.transaction.findMany({ where: { userId }, orderBy: { date: "asc" } });
  return NextResponse.json({
    ok: true,
    transactions: transactions.map(toDto),
  });
}
