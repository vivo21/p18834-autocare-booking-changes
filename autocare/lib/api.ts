import { NextResponse } from "next/server";
import { query } from "./db";

export type Dealer = {
  id: number;
  code: string;
  name: string;
  city: string;
  slot_capacity: number;
};

export function ok(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function fail(status: number, code: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error: code, ...extra }, { status });
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail: Record<string, unknown> = {}
  ) {
    super(code);
  }
}

export function errorResponse(e: unknown) {
  if (e instanceof ApiError) return fail(e.status, e.code, e.detail);
  console.error("[api] unhandled error:", e);
  return fail(500, "internal_error");
}

export async function readBody(req: Request): Promise<Record<string, any>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, any>) : {};
  } catch {
    return {};
  }
}

// 门店上下文来自 X-Dealer 头（值为门店 code）；缺头或未知门店一律 401。
export async function dealerFrom(req: Request): Promise<Dealer | null> {
  const code = (req.headers.get("x-dealer") || "").trim();
  if (!code) return null;
  const rows = await query<Dealer>(
    "SELECT id, code, name, city, slot_capacity FROM dealers WHERE code = $1",
    [code]
  );
  return rows[0] ?? null;
}
