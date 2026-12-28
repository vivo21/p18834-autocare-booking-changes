// 资金流水口径（轮次二）：取消费分档、改期费、退款流水去重。
import type { PoolClient } from "pg";
import { txQuery } from "./db";
import { roundPct } from "./pricing";

// 取消费率：距开始 ≥24 小时全退；2–24 小时扣 20%；2 小时内扣 50%。
export function cancelFeePct(startAt: Date, now: Date): number {
  const hours = (startAt.getTime() - now.getTime()) / 3600000;
  if (hours >= 24) return 0;
  if (hours >= 2) return 20;
  return 50;
}

export function calcCancel(startAt: Date, now: Date, payableCents: number, priorRescheduleFee: number) {
  const pct = cancelFeePct(startAt, now);
  const cancelFee = roundPct(payableCents, pct);
  // 累计退款不得超实付、也不得为负：改期费与取消费先从实付里扣，余下才退
  const refund = Math.max(0, payableCents - cancelFee - priorRescheduleFee);
  return { pct, cancelFee, refund };
}

export async function priorRescheduleFee(c: PoolClient, appointmentId: number | string): Promise<number> {
  const rows = await txQuery<{ s: number }>(
    c,
    "SELECT COALESCE(SUM(amount_cents),0)::int AS s FROM money_ledger WHERE appointment_id = $1 AND kind = 'reschedule_fee'",
    [appointmentId]
  );
  return rows[0].s;
}

export async function insertMoneyLedger(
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
