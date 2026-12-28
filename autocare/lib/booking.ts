// 预约核心（轮次一至三改造后）：下单 / 查询 / 列表 / 取消 / 改期 / 爽约。
// 结构：路由只做鉴权与入参读出；事务、容量、计价、流水、候补递补都在这里或 lib 内。
import { query, txQuery, withTx } from "./db";
import { ApiError, type Dealer } from "./api";
import { cellsAllowed, dealerHours, parseStartAt, slotCells, HOUR_MS } from "./slots";
import { buildQuote, type AddonRow, type CouponRow, type PackageRow } from "./pricing";
import {
  acquireCells,
  buildPresent,
  insertAppointmentTx,
  presentFromTx,
  releaseCells,
  toIso,
  type AppointmentRow,
  type CustomerRow
} from "./core";
import { calcCancel, insertMoneyLedger, priorRescheduleFee } from "./ledger";
import { offerNextForCell } from "./waitlist";

export type { AppointmentRow, CustomerRow } from "./core";

// 单条预约对外形态（详情接口用；列表走批量装配，不逐条查库）
export async function presentAppointment(row: AppointmentRow) {
  const pkg = (
    await query<{ code: string; name: string; duration_hours: number }>(
      "SELECT code, name, duration_hours FROM service_packages WHERE id = $1",
      [row.package_id]
    )
  )[0];
  const addons = await query<{ addon_id: number }>(
    "SELECT addon_id FROM appointment_addons WHERE appointment_id = $1 ORDER BY addon_id",
    [row.id]
  );
  return buildPresent(row, pkg ?? null, addons.map((a) => Number(a.addon_id)));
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
  const roles = slotCells(start, pkg.duration_hours);
  const hours = await dealerHours(dealer.id);
  if (!cellsAllowed(roles, hours)) throw new ApiError(422, "outside_slot_hours");

  const couponCode =
    typeof body.coupon_code === "string" && body.coupon_code.trim() ? body.coupon_code.trim() : null;

  return await withTx(async (c) => {
    // 幂等键快路径：同键重复提交直接回原单
    if (idemKey) {
      const ex = await txQuery<AppointmentRow>(c, "SELECT * FROM appointments WHERE idem_key = $1", [idemKey]);
      if (ex[0]) return { created: false, appointment: await presentFromTx(c, ex[0]) };
    }

    // 信用分低于 60：不得预约该门店的热门时段
    if (cust.credit_score < 60) {
      const hot = await txQuery<{ slot_hour: number }>(
        c,
        "SELECT slot_hour FROM hot_slots WHERE dealer_id = $1 AND slot_hour = ANY($2::smallint[])",
        [dealer.id, roles.map((x) => x.hour)]
      );
      if (hot.length > 0) throw new ApiError(403, "low_credit_hot_slot");
    }

    // 优惠券：存在 → 属于本人 → 未使用（核销时还会用条件更新兜一次并发）
    let coupon: CouponRow | null = null;
    if (couponCode) {
      const rows = await txQuery<CouponRow>(c, "SELECT * FROM coupons WHERE code = $1", [couponCode]);
      if (!rows[0]) throw new ApiError(404, "coupon_not_found");
      coupon = rows[0];
      if (coupon.customer_id !== cust.id) throw new ApiError(403, "coupon_not_yours");
      if (coupon.used_at) throw new ApiError(409, "coupon_used");
    }

    const quote = buildQuote(pkg, addons, cust.member_level, coupon);
    const res = await insertAppointmentTx(c, {
      dealer,
      cust,
      pkg,
      addons,
      start,
      breakdown: quote,
      idemKey,
      couponId: coupon ? coupon.id : null
    });
    if (res.existing) return { created: false, appointment: await presentFromTx(c, res.row) };

    if (coupon) {
      const cu = await txQuery<{ id: number }>(
        c,
        "UPDATE coupons SET used_at = now(), appointment_id = $2 WHERE id = $1 AND used_at IS NULL RETURNING id",
        [coupon.id, res.row.id]
      );
      if (!cu[0]) throw new ApiError(409, "coupon_used");
    }
    return { created: true, appointment: await presentFromTx(c, res.row) };
  });
}

// 列表：一条 JOIN 取本页全部行（COUNT(*) OVER() 顺带取总数），
// 再用一条 ANY 查询批量取加项——整条链路 2 条 SQL（外加门店解析 1 条），不做 N+1。
export async function listAppointments(dealer: Dealer, sp: URLSearchParams) {
  const where = ["a.dealer_id = $1"];
  const params: unknown[] = [dealer.id];
  let i = 2;
  const date = sp.get("date");
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(422, "invalid_date");
    const from = `${date}T00:00:00.000Z`;
    const to = new Date(Date.parse(from) + 86400000).toISOString();
    where.push(`a.start_at >= $${i}::timestamptz AND a.start_at < $${i + 1}::timestamptz`);
    params.push(from, to);
    i += 2;
  }
  const plate = sp.get("plate");
  if (plate) {
    where.push(`a.plate = $${i++}`);
    params.push(plate);
  }
  const status = sp.get("status");
  if (status) {
    where.push(`a.status = $${i++}`);
    params.push(status);
  }
  const page = Math.max(1, Number(sp.get("page") || 1) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(sp.get("page_size") || 20) || 20));

  type ListRow = AppointmentRow & {
    package_code: string;
    package_name: string;
    duration_hours: number;
    total_count: number;
  };
  const rows = await query<ListRow>(
    `SELECT a.*, p.code AS package_code, p.name AS package_name, p.duration_hours,
            COUNT(*) OVER()::int AS total_count
     FROM appointments a
     JOIN service_packages p ON p.id = a.package_id
     WHERE ${where.join(" AND ")}
     ORDER BY a.start_at ASC, a.id ASC
     LIMIT $${i} OFFSET $${i + 1}`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  let total: number;
  if (rows.length) {
    total = rows[0].total_count;
  } else {
    total = (
      await query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM appointments a WHERE ${where.join(" AND ")}`,
        params
      )
    )[0].n;
  }

  const addonMap = new Map<string, number[]>();
  if (rows.length) {
    const addRows = await query<{ appointment_id: string; addon_id: number }>(
      "SELECT appointment_id, addon_id FROM appointment_addons WHERE appointment_id = ANY($1::bigint[]) ORDER BY addon_id",
      [rows.map((r) => r.id)]
    );
    for (const r of addRows) {
      const k = String(r.appointment_id);
      const list = addonMap.get(k);
      if (list) list.push(Number(r.addon_id));
      else addonMap.set(k, [Number(r.addon_id)]);
    }
  }
  const items = rows.map((r) =>
    buildPresent(
      r,
      { code: r.package_code, name: r.package_name, duration_hours: r.duration_hours },
      addonMap.get(String(r.id)) ?? []
    )
  );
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

// 取消（轮次二+三）：行锁保证并发下只做一次；按距开始时长分档扣费；
// 退款记流水（dedupe_key 唯一）；释放时段格并对每个释放的格尝试叫候补下一位。
// 已取消的预约重复取消 → 原样回播放（幂等，不再退款、不再释放、不再叫号）。
export async function cancelAppointment(dealer: Dealer, id: number) {
  return await withTx(async (c) => {
    const rows = await txQuery<AppointmentRow>(
      c,
      "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2 FOR UPDATE",
      [id, dealer.id]
    );
    const appt = rows[0];
    if (!appt) throw new ApiError(404, "appointment_not_found");
    if (appt.status === "cancelled") {
      return { id: Number(appt.id), status: "cancelled", refund_cents: appt.refunded_cents, replayed: true };
    }
    if (appt.status !== "confirmed") throw new ApiError(409, "invalid_state");

    const start = new Date(appt.start_at);
    const prior = await priorRescheduleFee(c, appt.id);
    const { cancelFee, refund } = calcCancel(start, new Date(), appt.payable_cents, prior);

    await txQuery(c, "UPDATE appointments SET status = 'cancelled', refunded_cents = $2 WHERE id = $1", [
      appt.id,
      refund
    ]);
    await insertMoneyLedger(c, appt.id, "refund", refund, `refund:${appt.id}`);

    const durHours = Math.round((new Date(appt.end_at).getTime() - start.getTime()) / HOUR_MS);
    const cells = slotCells(start, durHours);
    await releaseCells(c, appt.dealer_id, cells);
    // 每个释放的格：该格没有待确认名额时叫 seq 最小的 waiting。
    // 前面的 UPDATE slot_usage 已锁住该格行，同格并发在这里串行。
    for (const cell of cells) {
      const cellStart = new Date(`${cell.date}T${String(cell.hour).padStart(2, "0")}:00:00.000Z`);
      await offerNextForCell(c, appt.dealer_id, cellStart);
    }
    return {
      id: Number(appt.id),
      status: "cancelled",
      refund_cents: refund,
      cancel_fee_cents: cancelFee,
      prior_fee_cents: prior,
      payable_cents: appt.payable_cents
    };
  });
}

// 改期（轮次一+二）：单事务内先释放原格再占新格（任一格满即 409 并回滚，原格不动）；
// 首次改期免费，第 2 次起每次扣实付的 10% 记改期费流水。改期释放不触发候补叫号。
export async function rescheduleAppointment(dealer: Dealer, id: number, body: Record<string, any>) {
  const newStart = parseStartAt(body.start_at);
  if (!newStart) throw new ApiError(422, "invalid_start_at");
  return await withTx(async (c) => {
    const rows = await txQuery<AppointmentRow>(
      c,
      "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2 FOR UPDATE",
      [id, dealer.id]
    );
    const appt = rows[0];
    if (!appt) throw new ApiError(404, "appointment_not_found");
    if (appt.status !== "confirmed") throw new ApiError(409, "invalid_state");
    const pkg = (
      await txQuery<PackageRow>(c, "SELECT * FROM service_packages WHERE id = $1", [appt.package_id])
    )[0];
    const dur = pkg.duration_hours;
    const oldStart = new Date(appt.start_at);
    if (newStart.getTime() === oldStart.getTime()) throw new ApiError(422, "same_start");
    const newCells = slotCells(newStart, dur);
    const hourRows = await txQuery<{ slot_hour: number }>(
      c,
      "SELECT slot_hour FROM dealer_slot_hours WHERE dealer_id = $1",
      [dealer.id]
    );
    if (!cellsAllowed(newCells, new Set(hourRows.map((r) => Number(r.slot_hour))))) {
      throw new ApiError(422, "outside_slot_hours");
    }

    // 先释放原格、再占新格：新格占不到时抛 409 → 整事务回滚，原格占位恢复
    await releaseCells(c, appt.dealer_id, slotCells(oldStart, dur));
    await acquireCells(c, appt.dealer_id, dealer.slot_capacity, newCells);

    const newEnd = new Date(newStart.getTime() + dur * HOUR_MS);
    const newCount = appt.reschedule_count + 1;
    let fee = 0;
    if (appt.reschedule_count >= 1) {
      fee = Math.floor((appt.payable_cents * 10 + 50) / 100);
      await insertMoneyLedger(c, appt.id, "reschedule_fee", fee, `resched:${appt.id}:${newCount}`);
    }
    const upd = await txQuery<AppointmentRow>(
      c,
      `UPDATE appointments SET start_at = $2, end_at = $3, bay_id = $4, reschedule_count = $5
       WHERE id = $1 RETURNING *`,
      [appt.id, newStart.toISOString(), newEnd.toISOString(), appt.bay_id, newCount]
    );
    return { ...(await presentFromTx(c, upd[0])), fee_cents: fee };
  });
}

// 爽约（轮次三）：只允许对已开始的 confirmed 预约标记；扣 20 分写信用流水（dedupe_key 唯一），
// 重复标记幂等（返回当前分数、不再扣）。爽约后时段已过，不做释放也不触发候补。
export async function noShowAppointment(dealer: Dealer, id: number) {
  return await withTx(async (c) => {
    const rows = await txQuery<AppointmentRow>(
      c,
      "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2 FOR UPDATE",
      [id, dealer.id]
    );
    const appt = rows[0];
    if (!appt) throw new ApiError(404, "appointment_not_found");
    if (appt.status === "no_show") {
      const cust = (
        await txQuery<CustomerRow>(c, "SELECT * FROM customers WHERE id = $1", [appt.customer_id])
      )[0];
      return {
        id: Number(appt.id),
        status: "no_show",
        credit_delta: -20,
        credit_score: cust.credit_score,
        replayed: true
      };
    }
    if (appt.status !== "confirmed") throw new ApiError(409, "invalid_state");
    if (new Date(appt.start_at).getTime() > Date.now()) throw new ApiError(409, "not_started");

    await txQuery(c, "UPDATE appointments SET status = 'no_show' WHERE id = $1", [appt.id]);
    const ins = await txQuery<{ id: string }>(
      c,
      `INSERT INTO credit_ledger (customer_id, delta, reason, dedupe_key)
       VALUES ($1, -20, 'no_show', $2) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
      [appt.customer_id, `no_show:${appt.id}`]
    );
    if (ins.length) {
      await txQuery(c, "UPDATE customers SET credit_score = credit_score - 20 WHERE id = $1", [
        appt.customer_id
      ]);
    }
    const cust = (
      await txQuery<CustomerRow>(c, "SELECT * FROM customers WHERE id = $1", [appt.customer_id])
    )[0];
    return { id: Number(appt.id), status: "no_show", credit_delta: -20, credit_score: cust.credit_score };
  });
}
