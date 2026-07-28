import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/src/lib/prisma";
import { auth } from "@/auth";
import { findFile, downloadFile, uploadFile } from "@/src/lib/drive";

export const runtime = "nodejs";

type AssetType = "stock" | "crypto" | "ars" | "cedear";
type Side = "buy" | "sell";

type TransactionInput = {
  id?: string;
  assetType?: string;
  side?: string;
  symbol?: string;
  assetName?: string;
  quantity?: number;
  price?: number;
  currency?: string;
  date?: string;
  notes?: string;
};

function isAssetType(value: string | undefined): value is AssetType {
  return value === "stock" || value === "crypto" || value === "ars" || value === "cedear";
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
  const currency = payload.currency === "ARS" ? "ARS" : "USD";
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
    currency,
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
  currency: string;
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
    currency: transaction.currency,
    date: transaction.date.toISOString().slice(0, 10),
    notes: transaction.notes,
  };
}

async function requireSessionData() {
  const session = await auth() as any;
  const userId = session?.user?.email;
  const accessToken = session?.accessToken;
  if (!userId) {
    return null;
  }
  return { userId, accessToken };
}

async function syncToDrive(userId: string, accessToken: string) {
  try {
    const transactions = await prisma.transaction.findMany({
      where: { userId },
      orderBy: { date: "asc" },
    });
    const mapped = transactions.map((t) => ({
      id: t.id,
      assetType: t.assetType,
      side: t.side,
      symbol: t.symbol,
      assetName: t.assetName,
      quantity: t.quantity,
      price: t.price,
      currency: t.currency,
      date: t.date.toISOString().slice(0, 10),
      notes: t.notes,
    }));
    const fileId = await findFile(accessToken);
    await uploadFile(accessToken, mapped, fileId);
  } catch (err) {
    console.error("Failed to sync transactions to Drive:", err);
  }
}

export async function GET() {
  const sessionData = await requireSessionData();
  if (!sessionData) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { userId, accessToken } = sessionData;

  let transactions = await prisma.transaction.findMany({
    where: { userId },
    orderBy: { date: "asc" },
  });

  if (transactions.length === 0 && accessToken) {
    const fileId = await findFile(accessToken);
    if (fileId) {
      const downloaded = await downloadFile(accessToken, fileId);
      if (downloaded && Array.isArray(downloaded) && downloaded.length > 0) {
        for (const tx of downloaded) {
          await prisma.transaction.upsert({
            where: { id: tx.id },
            update: {},
            create: {
              id: tx.id,
              userId,
              assetType: tx.assetType,
              side: tx.side,
              symbol: tx.symbol,
              assetName: tx.assetName || null,
              quantity: Number(tx.quantity),
              price: Number(tx.price),
              currency: tx.currency || "USD",
              date: new Date(tx.date),
              notes: tx.notes || "",
            },
          });
        }
        transactions = await prisma.transaction.findMany({
          where: { userId },
          orderBy: { date: "asc" },
        });
      }
    }
  }

  return NextResponse.json({
    transactions: transactions.map(toDto),
  });
}

export async function POST(req: NextRequest) {
  const sessionData = await requireSessionData();
  if (!sessionData) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { userId, accessToken } = sessionData;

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
      currency: parsed.currency,
      date: parsed.date,
      notes: parsed.notes,
    },
  });

  if (accessToken) {
    await syncToDrive(userId, accessToken);
  }

  return NextResponse.json({ transaction: toDto(created) }, { status: 201 });
}

export async function PUT(req: NextRequest) {
  const sessionData = await requireSessionData();
  if (!sessionData) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { userId, accessToken } = sessionData;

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
      currency: parsed.currency,
      date: parsed.date,
      notes: parsed.notes,
    },
  });

  if (accessToken) {
    await syncToDrive(userId, accessToken);
  }

  return NextResponse.json({ transaction: toDto(updated) });
}

export async function DELETE(req: NextRequest) {
  const sessionData = await requireSessionData();
  if (!sessionData) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { userId, accessToken } = sessionData;

  const id = req.nextUrl.searchParams.get("id");

  if (!id) {
    await prisma.transaction.deleteMany({ where: { userId } });
    if (accessToken) {
      await syncToDrive(userId, accessToken);
    }
    return NextResponse.json({ ok: true, transactions: [] });
  }

  await prisma.transaction.deleteMany({ where: { id, userId } });

  if (accessToken) {
    await syncToDrive(userId, accessToken);
  }

  const transactions = await prisma.transaction.findMany({ where: { userId }, orderBy: { date: "asc" } });
  return NextResponse.json({
    ok: true,
    transactions: transactions.map(toDto),
  });
}
