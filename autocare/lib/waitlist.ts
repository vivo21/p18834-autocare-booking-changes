// 候补（第二实现）：排号仍写 seq 供展示，但叫号按入队先后（created_at, id）扫描并加行锁；
// 同格只保留一个 offered 由部分唯一索引兜底。所有写操作先锁门店行，与预约侧同一锁序。
import type { PoolClient } from "pg";
import { ApiError, type Dealer } from "./api";
import { query, txQuery, withTx } from "./db";
import { cellsAllowed, dealerHours, parseStartAt, slotCells } from "./slots";
import { quote, type PackageRow } from "./pricing";
import {
  assertCellsAvailable,
  cellOccupancy,
  insertBooking,
  lockDealer,
  presentTx,
  type AppointmentRow,
  type CustomerRow
} from "./inventory";

export type WaitlistRow = {
  id: string;
  dealer_id: number;
  start_at: Date | string;
  customer_id: number;
  package_id: number;
  seq: number;
  status: string;
  offered_at: Date | string | null;
  expires_at: Date | string | null;
  appointment_id: string | number | null;
  created_at: Date | string;
};

export const OFFER_WINDOW_MS = 15 * 60000;

function ts(v: Date | string | null): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function presentEntry(row: WaitlistRow, phone?: string) {
  const out: Record<string, unknown> = {
    id: Number(row.id),
    dealer_id: row.dealer_id,
    start_at: ts(row.start_at),
    customer_id: row.customer_id,
    package_id: row.package_id,
    seq: Number(row.seq),
    status: row.status,
    offered_at: ts(row.offered_at),
    expires_at: ts(row.expires_at),
    appointment_id: row.appointment_id == null ? null : Number(row.appointment_id)
  };
  if (phone !== undefined) out.phone = phone;
  return out;
}

// 某格叫下一位：同格已有 offered 时不再叫号；否则按入队时间取最早一位 waiting。
export async function offerNextForCell(
  c: PoolClient,
  dealerId: number,
  startAt: Date
): Promise<WaitlistRow | null> {
  const startIso = startAt.toISOString();
  const already = await txQuery<{ id: string }>(
    c,
    "SELECT id FROM waitlist_entries WHERE dealer_id = $1 AND start_at = $2::timestamptz AND status = 'offered' LIMIT 1",
    [dealerId, startIso]
  );
  if (already.length) return null;
  const next = await txQuery<WaitlistRow>(
    c,
    `SELECT * FROM waitlist_entries
     WHERE dealer_id = $1 AND start_at = $2::timestamptz AND status = 'waiting'
     ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE`,
    [dealerId, startIso]
  );
  if (!next[0]) return null;
  const now = new Date();
  const expires = new Date(now.getTime() + OFFER_WINDOW_MS);
  await txQuery(
    c,
    "UPDATE waitlist_entries SET status = 'offered', offered_at = $2, expires_at = $3 WHERE id = $1",
    [next[0].id, now.toISOString(), expires.toISOString()]
  );
  return { ...next[0], status: "offered", offered_at: now.toISOString(), expires_at: expires.toISOString() };
}

export async function joinWaitlist(dealer: Dealer, body: Record<string, any>) {
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phone) throw new ApiError(400, "phone_required");
  const cust = (await query<CustomerRow>("SELECT * FROM customers WHERE phone = $1", [phone]))[0];
  if (!cust) throw new ApiError(404, "customer_not_found");
  const pkgId = Number(body.package_id);
  const pkg = (await query<PackageRow>("SELECT * FROM service_packages WHERE id = $1", [pkgId]))[0];
  if (!pkg) throw new ApiError(404, "package_not_found");
  const start = parseStartAt(body.start_at);
  if (!start) throw new ApiError(422, "invalid_start_at");
  const cells = slotCells(start, pkg.duration_hours);
  const hours = await dealerHours(dealer.id);
  if (!cellsAllowed(cells, hours)) throw new ApiError(422, "outside_slot_hours");

  return await withTx(async (c) => {
    await lockDealer(c, dealer.id);
    // 只有起始格已满才可候补；空位格直接拒
    const used = await cellOccupancy(c, dealer.id, cells[0]);
    if (used < dealer.slot_capacity) throw new ApiError(409, "slot_available");

    const dup = await txQuery<WaitlistRow>(
      c,
      `SELECT * FROM waitlist_entries
       WHERE dealer_id = $1 AND start_at = $2::timestamptz AND customer_id = $3 AND status = 'waiting'
       ORDER BY id LIMIT 1`,
      [dealer.id, start.toISOString(), cust.id]
    );
    if (dup[0]) return { created: false, entry: presentEntry(dup[0]) };

    const seq = (
      await txQuery<{ seq: number }>(
        c,
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM waitlist_entries WHERE dealer_id = $1 AND start_at = $2::timestamptz",
        [dealer.id, start.toISOString()]
      )
    )[0].seq;
    const ins = await txQuery<WaitlistRow>(
      c,
      `INSERT INTO waitlist_entries (dealer_id, start_at, customer_id, package_id, seq, status)
       VALUES ($1,$2,$3,$4,$5,'waiting') RETURNING *`,
      [dealer.id, start.toISOString(), cust.id, pkg.id, Number(seq)]
    );
    return { created: true, entry: presentEntry(ins[0]) };
  });
}

export async function listWaitlist(dealer: Dealer, startAtRaw: string | null) {
  const start = parseStartAt(startAtRaw);
  if (!start) throw new ApiError(422, "invalid_start_at");
  const rows = await query<WaitlistRow & { phone: string }>(
    `SELECT w.*, cu.phone FROM waitlist_entries w JOIN customers cu ON cu.id = w.customer_id
     WHERE w.dealer_id = $1 AND w.start_at = $2::timestamptz ORDER BY w.seq ASC`,
    [dealer.id, start.toISOString()]
  );
  return rows.map((r) => presentEntry(r, r.phone));
}

export async function confirmWaitlistEntry(dealer: Dealer, entryId: number) {
  return await withTx(async (c) => {
    await lockDealer(c, dealer.id);
    const rows = await txQuery<WaitlistRow>(
      c,
      "SELECT * FROM waitlist_entries WHERE id = $1 AND dealer_id = $2 FOR UPDATE",
      [entryId, dealer.id]
    );
    const entry = rows[0];
    if (!entry) throw new ApiError(404, "waitlist_not_found");
    if (entry.status === "confirmed") throw new ApiError(409, "already_confirmed");
    if (entry.status !== "offered") throw new ApiError(409, "not_offered");
    if (!entry.expires_at || new Date(entry.expires_at).getTime() <= Date.now()) {
      throw new ApiError(409, "offer_expired");
    }
    const pkg = (
      await txQuery<PackageRow>(c, "SELECT * FROM service_packages WHERE id = $1", [entry.package_id])
    )[0];
    const cust = (
      await txQuery<CustomerRow>(c, "SELECT * FROM customers WHERE id = $1", [entry.customer_id])
    )[0];
    const start = new Date(entry.start_at);
    const cells = slotCells(start, pkg.duration_hours);
    const hourRows = await txQuery<{ slot_hour: number }>(
      c,
      "SELECT slot_hour FROM dealer_slot_hours WHERE dealer_id = $1",
      [dealer.id]
    );
    if (!cellsAllowed(cells, new Set(hourRows.map((r) => Number(r.slot_hour))))) {
      throw new ApiError(422, "outside_slot_hours");
    }
    await assertCellsAvailable(c, dealer.id, dealer.slot_capacity, cells);
    const breakdown = quote(pkg, [], cust.member_level, null);
    // 幂等键 waitlist#<entryId>：同一名额不会确认出两张预约
    const ins = await insertBooking(c, {
      dealer,
      cust,
      pkg,
      addons: [],
      start,
      breakdown,
      idemKey: `waitlist#${entry.id}`,
      couponId: null
    });
    if (ins.existing) throw new ApiError(409, "already_confirmed");
    await txQuery(
      c,
      "UPDATE waitlist_entries SET status = 'confirmed', appointment_id = $2 WHERE id = $1",
      [entry.id, ins.row.id]
    );
    const merged: WaitlistRow = { ...entry, status: "confirmed", appointment_id: ins.row.id };
    return {
      entry: presentEntry(merged),
      appointment: await presentTx(c, ins.row as AppointmentRow)
    };
  });
}

export async function sweepWaitlist() {
  return await withTx(async (c) => {
    // 先按 dealer_id 升序锁住涉事门店行，再锁过期名额，锁序与下单/取消一致
    const dealersWithExpired = await txQuery<{ dealer_id: number }>(
      c,
      "SELECT DISTINCT dealer_id FROM waitlist_entries WHERE status = 'offered' AND expires_at <= now() ORDER BY dealer_id ASC"
    );
    for (const d of dealersWithExpired) await lockDealer(c, d.dealer_id);

    const expired = await txQuery<WaitlistRow>(
      c,
      "SELECT * FROM waitlist_entries WHERE status = 'offered' AND expires_at <= now() ORDER BY id ASC FOR UPDATE"
    );
    const expiredIds: number[] = [];
    for (const e of expired) {
      await txQuery(c, "UPDATE waitlist_entries SET status = 'expired' WHERE id = $1", [e.id]);
      expiredIds.push(Number(e.id));
    }
    const offered: Record<string, unknown>[] = [];
    for (const e of expired) {
      const next = await offerNextForCell(c, e.dealer_id, new Date(e.start_at));
      if (next) {
        offered.push({
          id: Number(next.id),
          seq: Number(next.seq),
          dealer_id: next.dealer_id,
          start_at: ts(next.start_at),
          expires_at: ts(next.expires_at)
        });
      }
    }
    return { expired: expiredIds, offered };
  });
}
