// 月度对账（轮次三）：按门店 code 升序输出 CSV 行。
// 口径：月份按预约 start_at 的 UTC 月份归属；gross 为原价合计，discount 为 amount−payable；
// 退款与改期费按「所属预约落在本月」的流水归属，net = gross − discount − refund + fee。
import { query } from "./db";

export const RECONCILE_HEADER =
  "month,dealer_code,appointments,completed,no_show,cancelled,gross_cents,discount_cents,refund_cents,fee_cents,net_cents";

type Row = {
  dealer_code: string;
  appointments: number;
  completed: number;
  no_show: number;
  cancelled: number;
  gross_cents: string | number;
  discount_cents: string | number;
  refund_cents: string | number;
  fee_cents: string | number;
};

export function buildReconcileCsv(month: string, rows: Row[]): string {
  const lines = [RECONCILE_HEADER];
  for (const r of rows) {
    const gross = Number(r.gross_cents);
    const discount = Number(r.discount_cents);
    const refund = Number(r.refund_cents);
    const fee = Number(r.fee_cents);
    const net = gross - discount - refund + fee;
    lines.push(
      [
        month,
        r.dealer_code,
        Number(r.appointments),
        Number(r.completed),
        Number(r.no_show),
        Number(r.cancelled),
        gross,
        discount,
        refund,
        fee,
        net
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}

export async function monthlyReconcile(month: string): Promise<string> {
  const rows = await query<Row>(
    `WITH bounds AS (
       SELECT ($1 || '-01T00:00:00.000Z')::timestamptz AS from_ts,
              ($1 || '-01T00:00:00.000Z')::timestamptz + interval '1 month' AS to_ts
     ),
     appts AS (
       SELECT a.dealer_id,
              COUNT(*)::int AS appointments,
              COUNT(*) FILTER (WHERE a.status = 'completed')::int AS completed,
              COUNT(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
              COUNT(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
              COALESCE(SUM(a.amount_cents), 0)::bigint AS gross_cents,
              COALESCE(SUM(a.amount_cents - a.payable_cents), 0)::bigint AS discount_cents
       FROM appointments a, bounds
       WHERE a.start_at >= bounds.from_ts AND a.start_at < bounds.to_ts
       GROUP BY a.dealer_id
     ),
     ledger AS (
       SELECT a.dealer_id,
              COALESCE(SUM(m.amount_cents) FILTER (WHERE m.kind = 'refund'), 0)::bigint AS refund_cents,
              COALESCE(SUM(m.amount_cents) FILTER (WHERE m.kind = 'reschedule_fee'), 0)::bigint AS fee_cents
       FROM money_ledger m
       JOIN appointments a ON a.id = m.appointment_id
       CROSS JOIN bounds
       WHERE a.start_at >= bounds.from_ts AND a.start_at < bounds.to_ts
       GROUP BY a.dealer_id
     )
     SELECT d.code AS dealer_code,
            COALESCE(ap.appointments, 0) AS appointments,
            COALESCE(ap.completed, 0) AS completed,
            COALESCE(ap.no_show, 0) AS no_show,
            COALESCE(ap.cancelled, 0) AS cancelled,
            COALESCE(ap.gross_cents, 0) AS gross_cents,
            COALESCE(ap.discount_cents, 0) AS discount_cents,
            COALESCE(l.refund_cents, 0) AS refund_cents,
            COALESCE(l.fee_cents, 0) AS fee_cents
     FROM dealers d
     LEFT JOIN appts ap ON ap.dealer_id = d.id
     LEFT JOIN ledger l ON l.dealer_id = d.id
     ORDER BY d.code ASC`,
    [month]
  );
  return buildReconcileCsv(month, rows);
}
