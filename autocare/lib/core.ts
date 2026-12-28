// 事务内原语：时段格占位/释放、工位分配、预约落库与对外形态。
// 放在独立模块，避免 booking.ts 与 waitlist.ts 相互引用成环。
import type { PoolClient } from "pg";
import { ApiError, type Dealer } from "./api";
import { txQuery } from "./db";
import { slotCells, type Cell } from "./slots";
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

export function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function buildPresent(
  row: AppointmentRow,
  pkg: { code: string; name: string; duration_hours: number } | null,
  addonIds: number[]
) {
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
    start_at: toIso(row.start_at),
    end_at: toIso(row.end_at),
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

export async function presentFromTx(c: PoolClient, row: AppointmentRow) {
  const pkg = (
    await txQuery<{ code: string; name: string; duration_hours: number }>(
      c,
      "SELECT code, name, duration_hours FROM service_packages WHERE id = $1",
      [row.package_id]
    )
  )[0];
  const addons = await txQuery<{ addon_id: number }>(
    c,
    "SELECT addon_id FROM appointment_addons WHERE appointment_id = $1 ORDER BY addon_id",
    [row.id]
  );
  return buildPresent(row, pkg ?? null, addons.map((a) => Number(a.addon_id)));
}

export async function pickFreeBayTx(
  c: PoolClient,
  dealerId: number,
  start: Date,
  end: Date
): Promise<number | null> {
  const rows = await txQuery<{ id: number }>(
    c,
    `SELECT b.id FROM bays b
     WHERE b.dealer_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM appointments a
         WHERE a.bay_id = b.id AND a.status = 'confirmed'
           AND a.start_at < $3 AND a.end_at > $2
       )
     ORDER BY b.id LIMIT 1`,
    [dealerId, start.toISOString(), end.toISOString()]
  );
  return rows[0]?.id ?? null;
}

// 占位：先确保计数行存在，再逐格做条件更新（occupied < capacity 才 +1）。
// 任一格满即抛 409 让整事务回滚——两小时套餐不会出现「占了第一格、第二格没占到」。
export async function acquireCells(
  c: PoolClient,
  dealerId: number,
  capacity: number,
  cells: Cell[]
): Promise<void> {
  for (const cell of cells) {
    await txQuery(
      c,
      `INSERT INTO slot_usage (dealer_id, slot_date, slot_hour, capacity, occupied)
       VALUES ($1,$2,$3,$4,0)
       ON CONFLICT (dealer_id, slot_date, slot_hour) DO NOTHING`,
      [dealerId, cell.date, cell.hour, capacity]
    );
  }
  for (const cell of cells) {
    const rows = await txQuery<{ occupied: number }>(
      c,
      `UPDATE slot_usage SET occupied = occupied + 1
       WHERE dealer_id = $1 AND slot_date = $2 AND slot_hour = $3 AND occupied < capacity
       RETURNING occupied`,
      [dealerId, cell.date, cell.hour]
    );
    if (!rows[0]) throw new ApiError(409, "capacity_full");
  }
}

export async function releaseCells(c: PoolClient, dealerId: number, cells: Cell[]): Promise<void> {
  for (const cell of cells) {
    await txQuery(
      c,
      `UPDATE slot_usage SET occupied = GREATEST(occupied - 1, 0)
       WHERE dealer_id = $1 AND slot_date = $2 AND slot_hour = $3`,
      [dealerId, cell.date, cell.hour]
    );
  }
}

export type CoreBooking = {
  dealer: Dealer;
  cust: CustomerRow;
  pkg: PackageRow;
  addons: AddonRow[];
  start: Date;
  breakdown: Breakdown;
  idemKey: string | null;
  couponId: number | null;
};

// 事务内落预约：写 appointments（幂等键冲突时返回原单）+ 占格 + 写加项。
// 占格失败直接抛错，由 withTx 回滚整笔（含刚插入的预约行）。
export async function insertAppointmentTx(
  c: PoolClient,
  b: CoreBooking
): Promise<{ row: AppointmentRow; existing: boolean }> {
  const duration = b.pkg.duration_hours;
  const end = new Date(b.start.getTime() + duration * 3600000);
  const cells = slotCells(b.start, duration);
  const bay = await pickFreeBayTx(c, b.dealer.id, b.start, end);
  const ins = await txQuery<AppointmentRow>(
    c,
    `INSERT INTO appointments
       (dealer_id, customer_id, package_id, bay_id, plate, start_at, end_at,
        amount_cents, payable_cents, coupon_id, idem_key, breakdown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (idem_key) DO NOTHING
     RETURNING *`,
    [
      b.dealer.id, b.cust.id, b.pkg.id, bay, b.cust.plate, b.start.toISOString(), end.toISOString(),
      b.breakdown.subtotal_cents, b.breakdown.payable_cents, b.couponId, b.idemKey,
      JSON.stringify(b.breakdown)
    ]
  );
  if (!ins[0]) {
    const ex = await txQuery<AppointmentRow>(c, "SELECT * FROM appointments WHERE idem_key = $1", [b.idemKey]);
    if (!ex[0]) throw new ApiError(500, "idempotency_conflict");
    return { row: ex[0], existing: true };
  }
  await acquireCells(c, b.dealer.id, b.dealer.slot_capacity, cells);
  for (const a of b.addons) {
    await txQuery(
      c,
      "INSERT INTO appointment_addons (appointment_id, addon_id, price_cents) VALUES ($1,$2,$3)",
      [ins[0].id, a.id, a.price_cents]
    );
  }
  return { row: ins[0], existing: false };
}
