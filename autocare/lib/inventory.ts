// 容量与预约落库（第二实现的核心差异点）：
// 不维护 slot_usage 计数行；每个写事务先 SELECT ... FROM dealers WHERE id=$1 FOR UPDATE
// 锁住门店行把同店写操作串行化，再按 appointments 里 confirmed 且与目标时段重叠的行数现算占用。
// 同一门店的预约/改期/取消/候补确认都走这条锁序（先门店行、后预约/候补行），避免交叉死锁。
import type { PoolClient } from "pg";
import { ApiError, type Dealer } from "./api";
import { txQuery } from "./db";
import { HOUR_MS, type Cell } from "./slots";
import type { AddonRow, Breakdown, PackageRow } from "./pricing";

export type CustomerRow = {
  id: number;
  phone: string;
  name: string;
  plate: string;
  member_level: string;
  credit_score: number;
};

export type AppointmentRow = {
  id: string;
  dealer_id: number;
  customer_id: number;
  package_id: number;
  bay_id: number | null;
  plate: string;
  start_at: Date | string;
  end_at: Date | string;
  status: string;
  amount_cents: number;
  payable_cents: number;
  refunded_cents: number;
  coupon_id: number | null;
  reschedule_count: number;
  idem_key: string | null;
  breakdown: Breakdown;
};

export function iso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function present(row: AppointmentRow, pkg: { code: string; name: string; duration_hours: number } | null, addonIds: number[]) {
  return {
    id: Number(row.id),
    dealer_id: row.dealer_id,
    customer_id: row.customer_id,
    package_id: row.package_id,
    package_code: pkg?.code ?? null,
    package_name: pkg?.name ?? null,
    duration_hours: pkg?.duration_hours ?? null,
    bay_id: row.bay_id,
    plate: row.plate,
    start_at: iso(row.start_at),
    end_at: iso(row.end_at),
    status: row.status,
    amount_cents: row.amount_cents,
    payable_cents: row.payable_cents,
    refunded_cents: row.refunded_cents,
    coupon_id: row.coupon_id,
    reschedule_count: row.reschedule_count,
    addon_ids: addonIds,
    breakdown: row.breakdown
  };
}

export async function presentTx(c: PoolClient, row: AppointmentRow) {
  const pkg = (
    await txQuery<{ code: string; name: string; duration_hours: number }>(
      c,
      "SELECT code, name, duration_hours FROM service_packages WHERE id = $1",
      [row.package_id]
    )
  )[0];
  const ad = await txQuery<{ addon_id: number }>(
    c,
    "SELECT addon_id FROM appointment_addons WHERE appointment_id = $1 ORDER BY addon_id",
    [row.id]
  );
  return present(row, pkg ?? null, ad.map((x) => Number(x.addon_id)));
}

export async function lockDealer(c: PoolClient, dealerId: number): Promise<void> {
  const rows = await txQuery<{ id: number }>(
    c,
    "SELECT id FROM dealers WHERE id = $1 FOR UPDATE",
    [dealerId]
  );
  if (!rows[0]) throw new ApiError(404, "dealer_not_found");
}

export function cellStart(cell: Cell): Date {
  return new Date(`${cell.date}T${String(cell.hour).padStart(2, "0")}:00:00.000Z`);
}

// 某格当前占用：与 [格起点, 格起点+1h) 有交集的 confirmed 预约条数（可排除某张预约自身）。
export async function cellOccupancy(
  c: PoolClient,
  dealerId: number,
  cell: Cell,
  excludeAppointmentId: number | null = null
): Promise<number> {
  const from = cellStart(cell);
  const to = new Date(from.getTime() + HOUR_MS);
  const rows = await txQuery<{ n: number }>(
    c,
    `SELECT COUNT(*)::int AS n FROM appointments
     WHERE dealer_id = $1 AND status = 'confirmed'
       AND start_at < $3::timestamptz AND end_at > $2::timestamptz
       AND ($4::bigint IS NULL OR id <> $4::bigint)`,
    [dealerId, from.toISOString(), to.toISOString(), excludeAppointmentId]
  );
  return rows[0].n;
}

export async function assertCellsAvailable(
  c: PoolClient,
  dealerId: number,
  capacity: number,
  cells: Cell[],
  excludeAppointmentId: number | null = null
): Promise<void> {
  for (const cell of cells) {
    const used = await cellOccupancy(c, dealerId, cell, excludeAppointmentId);
    if (used >= capacity) throw new ApiError(409, "capacity_full");
  }
}

export async function pickBay(
  c: PoolClient,
  dealerId: number,
  start: Date,
  end: Date,
  excludeAppointmentId: number | null = null
): Promise<number | null> {
  const rows = await txQuery<{ id: number }>(
    c,
    `SELECT b.id FROM bays b
     WHERE b.dealer_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM appointments a
         WHERE a.bay_id = b.id AND a.status = 'confirmed'
           AND a.start_at < $3::timestamptz AND a.end_at > $2::timestamptz
           AND ($4::bigint IS NULL OR a.id <> $4::bigint)
       )
     ORDER BY b.id LIMIT 1`,
    [dealerId, start.toISOString(), end.toISOString(), excludeAppointmentId]
  );
  return rows[0]?.id ?? null;
}

export type NewBooking = {
  dealer: Dealer;
  cust: CustomerRow;
  pkg: PackageRow;
  addons: AddonRow[];
  start: Date;
  breakdown: Breakdown;
  idemKey: string | null;
  couponId: number | null;
};

// 事务内落预约：分配工位 → 插预约行（幂等键冲突时回原单）→ 写加项。容量由调用方先行校验。
export async function insertBooking(
  c: PoolClient,
  b: NewBooking
): Promise<{ row: AppointmentRow; existing: boolean }> {
  const end = new Date(b.start.getTime() + b.pkg.duration_hours * HOUR_MS);
  const bay = await pickBay(c, b.dealer.id, b.start, end);
  const ins = await txQuery<AppointmentRow>(
    c,
    `INSERT INTO appointments
       (dealer_id, customer_id, package_id, bay_id, plate, start_at, end_at,
        amount_cents, payable_cents, coupon_id, idem_key, breakdown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (idem_key) DO NOTHING
     RETURNING *`,
    [
      b.dealer.id, b.cust.id, b.pkg.id, bay, b.cust.plate,
      b.start.toISOString(), end.toISOString(),
      b.breakdown.subtotal_cents, b.breakdown.payable_cents, b.couponId,
      b.idemKey, JSON.stringify(b.breakdown)
    ]
  );
  if (!ins[0]) {
    const ex = await txQuery<AppointmentRow>(
      c,
      "SELECT * FROM appointments WHERE idem_key = $1",
      [b.idemKey]
    );
    if (!ex[0]) throw new ApiError(500, "idempotency_conflict");
    return { row: ex[0], existing: true };
  }
  for (const a of b.addons) {
    await txQuery(
      c,
      "INSERT INTO appointment_addons (appointment_id, addon_id, price_cents) VALUES ($1,$2,$3)",
      [ins[0].id, a.id, a.price_cents]
    );
  }
  return { row: ins[0], existing: false };
}
