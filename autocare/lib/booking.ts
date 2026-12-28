// 预约核心（轮次零）：下单、查询、列表、取消。
// 结构：路由只做鉴权与入参读出，业务都在这里，便于逐轮按变更单改造。
import { query } from "./db";
import { ApiError, type Dealer } from "./api";
import { cellsAllowed, dealerHours, parseStartAt, slotCells } from "./slots";
import { buildQuote, type AddonRow, type Breakdown, type PackageRow } from "./pricing";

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

// 单条预约的对外形态。轮次零实现较粗糙：每条都单独查套餐与加项（列表 N+1）。
export async function presentAppointment(row: AppointmentRow) {
  const pkg = (
    await query<{ code: string; name: string; duration_hours: number }>(
      "SELECT code, name, duration_hours FROM service_packages WHERE id = $1",
      [row.package_id]
    )
  )[0];
  const addons = await query<{ id: number }>(
    "SELECT addon_id AS id FROM appointment_addons WHERE appointment_id = $1 ORDER BY addon_id",
    [row.id]
  );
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
    addon_ids: addons.map((a) => a.id),
    breakdown: row.breakdown
  };
}

export async function pickFreeBay(dealerId: number, start: Date, end: Date): Promise<number | null> {
  const rows = await query<{ id: number }>(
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

export async function createAppointment(
  dealer: Dealer,
  body: Record<string, any>,
  idemKey: string | null
) {
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phone) throw new ApiError(400, "phone_required");
  const cust = (
    await query<CustomerRow>("SELECT * FROM customers WHERE phone = $1", [phone])
  )[0];
  if (!cust) throw new ApiError(404, "customer_not_found");

  const pkgId = Number(body.package_id);
  if (!Number.isInteger(pkgId) || pkgId <= 0) throw new ApiError(422, "invalid_package_id");
  const pkg = (
    await query<PackageRow>("SELECT * FROM service_packages WHERE id = $1", [pkgId])
  )[0];
  if (!pkg) throw new ApiError(404, "package_not_found");

  const rawAddons: unknown[] = Array.isArray(body.addon_ids) ? body.addon_ids : [];
  const addonIds = [...new Set(rawAddons.map((x) => Number(x)))].sort((a, b) => a - b);
  if (addonIds.some((x) => !Number.isInteger(x) || x <= 0)) {
    throw new ApiError(422, "invalid_addon_ids");
  }
  const addons = addonIds.length
    ? await query<AddonRow>(
        "SELECT id, code, name, kind, price_cents FROM addons WHERE id = ANY($1::int[]) ORDER BY id",
        [addonIds]
      )
    : [];
  if (addons.length !== addonIds.length) throw new ApiError(422, "addon_not_found");

  const start = parseStartAt(body.start_at);
  if (!start) throw new ApiError(422, "invalid_start_at");
  const duration = pkg.duration_hours;
  const cells = slotCells(start, duration);
  const hours = await dealerHours(dealer.id);
  if (!cellsAllowed(cells, hours)) throw new ApiError(422, "outside_slot_hours");
  const end = new Date(start.getTime() + duration * 3600000);

  // 幂等键：同键重复提交返回同一张预约
  if (idemKey) {
    const ex = await query<AppointmentRow>("SELECT * FROM appointments WHERE idem_key = $1", [idemKey]);
    if (ex[0]) return { created: false, appointment: await presentAppointment(ex[0]) };
  }

  // 轮次零的容量检查：数「与目标时段重叠的生效预约条数」，与 容量×时长 比较。
  // 先查后插、无锁、按条数而非按格计——两小时跨满格与并发都会漏。
  const overlap = (
    await query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM appointments
       WHERE dealer_id = $1 AND status = 'confirmed' AND start_at < $2 AND end_at > $3`,
      [dealer.id, end.toISOString(), start.toISOString()]
    )
  )[0].n;
  if (overlap >= dealer.slot_capacity * duration) throw new ApiError(409, "capacity_full");

  const quote = buildQuote(pkg, addons);
  const bay = await pickFreeBay(dealer.id, start, end);
  const ins = await query<AppointmentRow>(
    `INSERT INTO appointments
       (dealer_id, customer_id, package_id, bay_id, plate, start_at, end_at,
        amount_cents, payable_cents, idem_key, breakdown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (idem_key) DO NOTHING
     RETURNING *`,
    [
      dealer.id, cust.id, pkg.id, bay, cust.plate, start.toISOString(), end.toISOString(),
      quote.subtotal_cents, quote.payable_cents, idemKey, JSON.stringify(quote)
    ]
  );
  if (!ins[0]) {
    const ex = await query<AppointmentRow>("SELECT * FROM appointments WHERE idem_key = $1", [idemKey]);
    if (!ex[0]) throw new ApiError(500, "idempotency_conflict");
    return { created: false, appointment: await presentAppointment(ex[0]) };
  }
  for (const a of addons) {
    await query(
      "INSERT INTO appointment_addons (appointment_id, addon_id, price_cents) VALUES ($1,$2,$3)",
      [ins[0].id, a.id, a.price_cents]
    );
  }
  return { created: true, appointment: await presentAppointment(ins[0]) };
}

export async function listAppointments(dealer: Dealer, sp: URLSearchParams) {
  const where = ["dealer_id = $1"];
  const params: unknown[] = [dealer.id];
  let i = 2;
  const date = sp.get("date");
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(422, "invalid_date");
    const from = `${date}T00:00:00.000Z`;
    const to = new Date(Date.parse(from) + 86400000).toISOString();
    where.push(`start_at >= $${i}::timestamptz AND start_at < $${i + 1}::timestamptz`);
    params.push(from, to);
    i += 2;
  }
  const plate = sp.get("plate");
  if (plate) {
    where.push(`plate = $${i++}`);
    params.push(plate);
  }
  const status = sp.get("status");
  if (status) {
    where.push(`status = $${i++}`);
    params.push(status);
  }
  const page = Math.max(1, Number(sp.get("page") || 1) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(sp.get("page_size") || 20) || 20));
  const total = (
    await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM appointments WHERE ${where.join(" AND ")}`, params)
  )[0].n;
  const rows = await query<AppointmentRow>(
    `SELECT * FROM appointments WHERE ${where.join(" AND ")}
     ORDER BY start_at ASC, id ASC LIMIT $${i} OFFSET $${i + 1}`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  const items = [];
  for (const r of rows) items.push(await presentAppointment(r));
  return { items, total, page, page_size: pageSize };
}

export async function getAppointment(dealer: Dealer, id: number) {
  const rows = await query<AppointmentRow>(
    "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2",
    [id, dealer.id]
  );
  if (!rows[0]) throw new ApiError(404, "appointment_not_found");
  return presentAppointment(rows[0]);
}

// 轮次零的取消：只把状态置为 cancelled 并按实付全额记退款（无分档、不释放时段）。
export async function cancelAppointment(dealer: Dealer, id: number) {
  const rows = await query<AppointmentRow>(
    "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2",
    [id, dealer.id]
  );
  if (!rows[0]) throw new ApiError(404, "appointment_not_found");
  let appt = rows[0];
  if (appt.status === "confirmed") {
    const upd = await query<AppointmentRow>(
      `UPDATE appointments SET status = 'cancelled', refunded_cents = payable_cents
       WHERE id = $1 AND status = 'confirmed' RETURNING *`,
      [id]
    );
    if (upd[0]) appt = upd[0];
  } else if (appt.status !== "cancelled") {
    throw new ApiError(409, "invalid_state");
  }
  return { id: Number(appt.id), status: appt.status, refund_cents: appt.refunded_cents };
}
