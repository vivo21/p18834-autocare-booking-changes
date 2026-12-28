// 候补队列（轮次三）：按格排号、取消释放只叫下一位、15 分钟确认窗、过期顺延。
import type { PoolClient } from "pg";
import { ApiError, type Dealer } from "./api";
import { query, txQuery, withTx } from "./db";
import { cellsAllowed, dealerHours, parseStartAt, slotCells } from "./slots";
import { buildQuote, type PackageRow } from "./pricing";
import { insertAppointmentTx, presentFromTx, type CustomerRow } from "./core";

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

export const WAITLIST_WINDOW_MS = 15 * 60000;

function isoOrNull(v: Date | string | null): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function presentWaitlist(row: WaitlistRow, phone?: string) {
  const out: Record<string, unknown> = {
    id: Number(row.id),
    dealer_id: row.dealer_id,
    start_at: isoOrNull(row.start_at),
    customer_id: row.customer_id,
    package_id: row.package_id,
    seq: Number(row.seq),
    status: row.status,
    offered_at: isoOrNull(row.offered_at),
    expires_at: isoOrNull(row.expires_at),
    appointment_id: row.appointment_id == null ? null : Number(row.appointment_id)
  };
  if (phone !== undefined) out.phone = phone;
  return out;
}

// 在某格上叫下一位：同格已有待确认（offered）时不再叫号（同格同时只保留一个名额），
// 否则取 seq 最小的 waiting 置为 offered 并写 15 分钟确认窗。
// 调用方持有该格计数行锁（取消事务里的 UPDATE slot_usage），同格并发自然串行。
export async function offerNextForCell(
  c: PoolClient,
  dealerId: number,
  startAt: Date
): Promise<WaitlistRow | null> {
  const startIso = startAt.toISOString();
  const existing = await txQuery<{ id: string }>(
    c,
    "SELECT id FROM waitlist_entries WHERE dealer_id = $1 AND start_at = $2 AND status = 'offered' LIMIT 1",
    [dealerId, startIso]
  );
  if (existing.length) return null;
  const next = await txQuery<WaitlistRow>(
    c,
    `SELECT * FROM waitlist_entries
     WHERE dealer_id = $1 AND start_at = $2 AND status = 'waiting'
     ORDER BY seq ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [dealerId, startIso]
  );
  if (!next[0]) return null;
  const now = new Date();
  const expires = new Date(now.getTime() + WAITLIST_WINDOW_MS);
  await txQuery(
    c,
    "UPDATE waitlist_entries SET status = 'offered', offered_at = $2, expires_at = $3 WHERE id = $1",
    [next[0].id, now.toISOString(), expires.toISOString()]
  );
  return {
    ...next[0],
    status: "offered",
    offered_at: now.toISOString(),
    expires_at: expires.toISOString()
  };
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
  const cell = cells[0];

  return await withTx(async (c) => {
    await txQuery(
      c,
      `INSERT INTO slot_usage (dealer_id, slot_date, slot_hour, capacity, occupied)
       VALUES ($1,$2,$3,$4,0)
       ON CONFLICT (dealer_id, slot_date, slot_hour) DO NOTHING`,
      [dealer.id, cell.date, cell.hour, dealer.slot_capacity]
    );
    // 锁住起始格计数行：同格并发候补在这里串行，序号不重不漏
    const u = (
      await txQuery<{ occupied: number; capacity: number }>(
        c,
        `SELECT occupied, capacity FROM slot_usage
         WHERE dealer_id = $1 AND slot_date = $2 AND slot_hour = $3 FOR UPDATE`,
        [dealer.id, cell.date, cell.hour]
      )
    )[0];
    const capacity = Math.min(Number(u.capacity), dealer.slot_capacity);
    if (Number(u.occupied) < capacity) throw new ApiError(409, "slot_available");

    const dup = await txQuery<WaitlistRow>(
      c,
      `SELECT * FROM waitlist_entries
       WHERE dealer_id = $1 AND start_at = $2 AND customer_id = $3 AND status = 'waiting'
       ORDER BY id LIMIT 1`,
      [dealer.id, start.toISOString(), cust.id]
    );
    if (dup[0]) return { created: false, entry: presentWaitlist(dup[0]) };

    const seq = (
      await txQuery<{ seq: number }>(
        c,
        "SELECT COALESCE(MAX(seq),0) + 1 AS seq FROM waitlist_entries WHERE dealer_id = $1 AND start_at = $2",
        [dealer.id, start.toISOString()]
      )
    )[0].seq;
    const ins = await txQuery<WaitlistRow>(
      c,
      `INSERT INTO waitlist_entries (dealer_id, start_at, customer_id, package_id, seq, status)
       VALUES ($1,$2,$3,$4,$5,'waiting') RETURNING *`,
      [dealer.id, start.toISOString(), cust.id, pkg.id, Number(seq)]
    );
    return { created: true, entry: presentWaitlist(ins[0]) };
  });
}

export async function listWaitlist(dealer: Dealer, startAtRaw: string | null) {
  const start = parseStartAt(startAtRaw);
  if (!start) throw new ApiError(422, "invalid_start_at");
  const rows = await query<WaitlistRow & { phone: string }>(
    `SELECT w.*, cu.phone FROM waitlist_entries w JOIN customers cu ON cu.id = w.customer_id
     WHERE w.dealer_id = $1 AND w.start_at = $2 ORDER BY w.seq ASC`,
    [dealer.id, start.toISOString()]
  );
  return rows.map((r) => presentWaitlist(r, r.phone));
}

export async function confirmWaitlistEntry(dealer: Dealer, entryId: number) {
  return await withTx(async (c) => {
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
    const quote = buildQuote(pkg, [], cust.member_level, null);
    // 用 waitlist:<entryId> 作幂等键：同一名额不会被确认出两张预约
    const ins = await insertAppointmentTx(c, {
      dealer,
      cust,
      pkg,
      addons: [],
      start,
      breakdown: quote,
      idemKey: `waitlist:${entry.id}`,
      couponId: null
    });
    if (ins.existing) throw new ApiError(409, "already_confirmed");
    await txQuery(
      c,
      "UPDATE waitlist_entries SET status = 'confirmed', appointment_id = $2 WHERE id = $1",
      [entry.id, ins.row.id]
    );
    const updated: WaitlistRow = { ...entry, status: "confirmed", appointment_id: ins.row.id };
    return { entry: presentWaitlist(updated), appointment: await presentFromTx(c, ins.row) };
  });
}

export async function sweepWaitlist() {
  return await withTx(async (c) => {
    const expired = await txQuery<WaitlistRow>(
      c,
      "SELECT * FROM waitlist_entries WHERE status = 'offered' AND expires_at <= now() FOR UPDATE SKIP LOCKED"
    );
    const expiredIds: number[] = [];
    for (const e of expired) {
      await txQuery(c, "UPDATE waitlist_entries SET status = 'expired' WHERE id = $1", [e.id]);
      expiredIds.push(Number(e.id));
    }
    const offered: Record<string, unknown>[] = [];
    for (const e of expired) {
      const nxt = await offerNextForCell(c, e.dealer_id, new Date(e.start_at));
      if (nxt) {
        offered.push({
          id: Number(nxt.id),
          seq: Number(nxt.seq),
          dealer_id: nxt.dealer_id,
          start_at: isoOrNull(nxt.start_at),
          expires_at: isoOrNull(nxt.expires_at)
        });
      }
    }
    return { expired: expiredIds, offered };
  });
}
