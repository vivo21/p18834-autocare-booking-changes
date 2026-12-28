// 资金口径（第二实现）：取消费分档、改期费、退款流水去重。
import type { PoolClient } from "pg";
import { txQuery } from "./db";
import { pctOf } from "./pricing";

const HOUR = 3600000;

// 距开始 ≥24h 全退；2–24h 扣 20%；不足 2h 扣 50%。
export function cancelPct(startAt: Date, now: Date): number {
  const left = startAt.getTime() - now.getTime();
  if (left >= 24 * HOUR) return 0;
  if (left >= 2 * HOUR) return 20;
  return 50;
}

export function cancelAmounts(
  startAt: Date,
  now: Date,
  payableCents: number,
  priorFeeCents: number
): { pct: number; fee: number; refund: number } {
  const pct = cancelPct(startAt, now);
  const fee = pctOf(payableCents, pct);
  // 改期费与取消费都从实付里出，累计退款不为负、不超实付
  const refund = Math.max(0, payableCents - fee - priorFeeCents);
  return { pct, fee, refund };
}

export async function rescheduleFeesPaid(
  c: PoolClient,
  appointmentId: number | string
): Promise<number> {
  const rows = await txQuery<{ total: number }>(
    c,
    `SELECT COALESCE(SUM(amount_cents), 0)::int AS total
     FROM money_ledger WHERE appointment_id = $1 AND kind = 'reschedule_fee'`,
    [appointmentId]
  );
  return rows[0].total;
}

export async function recordMoney(
  c: PoolClient,
  appointmentId: number | string,
  kind: "refund" | "reschedule_fee",
  amountCents: number,
  dedupeKey: string
): Promise<void> {
  await txQuery(
    c,
    `INSERT INTO money_ledger (appointment_id, kind, amount_cents, dedupe_key)
     VALUES ($1,$2,$3,$4) ON CONFLICT (dedupe_key) DO NOTHING`,
    [appointmentId, kind, amountCents, dedupeKey]
  );
}
