// 月度对账（第二实现）：把当月预约行与流水行取回，在 JS 里按门店聚合后拼 CSV。
import { query } from "./db";

export const HEADER =
  "month,dealer_code,appointments,completed,no_show,cancelled,gross_cents,discount_cents,refund_cents,fee_cents,net_cents";

type DealerRow = { id: number; code: string };
type ApptRow = { dealer_id: number; status: string; amount_cents: number; payable_cents: number };
type MoneyRow = { dealer_id: number; kind: string; amount_cents: number };

type Bucket = {
  appointments: number;
  completed: number;
  no_show: number;
  cancelled: number;
  gross: number;
  discount: number;
  refund: number;
  fee: number;
};

function monthBounds(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const from = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01T00:00:00.000Z`;
  const to = `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-01T00:00:00.000Z`;
  return [from, to];
}

export async function monthlyReconcileCsv(month: string): Promise<string> {
  const [from, to] = monthBounds(month);

  const dealers = await query<DealerRow>("SELECT id, code FROM dealers ORDER BY code ASC");
  const appts = await query<ApptRow>(
    `SELECT dealer_id, status, amount_cents, payable_cents FROM appointments
     WHERE start_at >= $1::timestamptz AND start_at < $2::timestamptz`,
    [from, to]
  );
  const money = await query<MoneyRow>(
    `SELECT a.dealer_id, l.kind, l.amount_cents
     FROM money_ledger l JOIN appointments a ON a.id = l.appointment_id
     WHERE a.start_at >= $1::timestamptz AND a.start_at < $2::timestamptz`,
    [from, to]
  );

  const buckets = new Map<number, Bucket>();
  for (const d of dealers) {
    buckets.set(d.id, {
      appointments: 0,
      completed: 0,
      no_show: 0,
      cancelled: 0,
      gross: 0,
      discount: 0,
      refund: 0,
      fee: 0
    });
  }
  for (const a of appts) {
    const b = buckets.get(a.dealer_id);
    if (!b) continue;
    b.appointments += 1;
    if (a.status === "completed") b.completed += 1;
    else if (a.status === "no_show") b.no_show += 1;
    else if (a.status === "cancelled") b.cancelled += 1;
    b.gross += Number(a.amount_cents);
    b.discount += Number(a.amount_cents) - Number(a.payable_cents);
  }
  for (const m of money) {
    const b = buckets.get(m.dealer_id);
    if (!b) continue;
    if (m.kind === "refund") b.refund += Number(m.amount_cents);
    else if (m.kind === "reschedule_fee") b.fee += Number(m.amount_cents);
  }

  const lines = [HEADER];
  for (const d of dealers) {
    const b = buckets.get(d.id)!;
    // net = gross − discount − refund + fee；门店无数据时整行 0
    const net = b.gross - b.discount - b.refund + b.fee;
    lines.push(
      [
        month,
        d.code,
        b.appointments,
        b.completed,
        b.no_show,
        b.cancelled,
        b.gross,
        b.discount,
        b.refund,
        b.fee,
        net
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}
