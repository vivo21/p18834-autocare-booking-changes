// 预约核心（第二实现）：写操作统一「先锁门店行、再按预约表现算占用」，
// 不读写 slot_usage 计数表；取消/改期/爽约均在同店串行下完成，不依赖条件更新占用行。
import { query, txQuery, withTx } from "./db";
import { ApiError, type Dealer } from "./api";
import { cellsAllowed, dealerHours, parseStartAt, slotCells, HOUR_MS } from "./slots";
import { pctOf, quote, type AddonRow, type CouponRow, type PackageRow } from "./pricing";
import {
  assertCellsAvailable,
  cellStart,
  insertBooking,
  iso,
  lockDealer,
  pickBay,
  present,
  presentTx,
  type AppointmentRow,
  type CustomerRow
} from "./inventory";
import { cancelAmounts, recordMoney, rescheduleFeesPaid } from "./ledger";
import { offerNextForCell } from "./waitlist";

export type { AppointmentRow, CustomerRow } from "./inventory";

// 单条预约对外形态（详情接口用）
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
  return present(row, pkg ?? null, addons.map((a) => Number(a.addon_id)));
}

export async function createAppointment(
  dealer: Dealer,
  body: Record<string, any>,
  idemKey: string | null
) {
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phone) throw new ApiError(400, "phone_required");
  const cust = (await query<CustomerRow>("SELECT * FROM customers WHERE phone = $1", [phone]))[0];
  if (!cust) throw new ApiError(404, "customer_not_found");

  const pkgId = Number(body.package_id);
  if (!Number.isInteger(pkgId) || pkgId <= 0) throw new ApiError(422, "invalid_package_id");
  const pkg = (await query<PackageRow>("SELECT * FROM service_packages WHERE id = $1", [pkgId]))[0];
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
  const cells = slotCells(start, pkg.duration_hours);
  const hours = await dealerHours(dealer.id);
  if (!cellsAllowed(cells, hours)) throw new ApiError(422, "outside_slot_hours");

  const couponCode =
    typeof body.coupon_code === "string" && body.coupon_code.trim() ? body.coupon_code.trim() : null;

  return await withTx(async (c) => {
    // 锁门店行：同店所有下单/改期/取消/候补确认串行，按预约表现算的容量才可靠
    await lockDealer(c, dealer.id);

    if (idemKey) {
      const ex = await txQuery<AppointmentRow>(
        c,
        "SELECT * FROM appointments WHERE idem_key = $1",
        [idemKey]
      );
      if (ex[0]) return { created: false, appointment: await presentTx(c, ex[0]) };
    }

    if (cust.credit_score < 60) {
      const hot = await txQuery<{ slot_hour: number }>(
        c,
        "SELECT slot_hour FROM hot_slots WHERE dealer_id = $1 AND slot_hour = ANY($2::smallint[])",
        [dealer.id, cells.map((x) => x.hour)]
      );
      if (hot.length > 0) throw new ApiError(403, "low_credit_hot_slot");
    }

    let coupon: CouponRow | null = null;
    if (couponCode) {
      const rows = await txQuery<CouponRow>(c, "SELECT * FROM coupons WHERE code = $1", [couponCode]);
      if (!rows[0]) throw new ApiError(404, "coupon_not_found");
      coupon = rows[0];
      if (coupon.customer_id !== cust.id) throw new ApiError(403, "coupon_not_yours");
      if (coupon.used_at) throw new ApiError(409, "coupon_used");
    }

    // 现算占用：任一格达到门店容量即整单拒（含两小时跨格场景）
    await assertCellsAvailable(c, dealer.id, dealer.slot_capacity, cells);

    const breakdown = quote(pkg, addons, cust.member_level, coupon);
    const res = await insertBooking(c, {
      dealer,
      cust,
      pkg,
      addons,
      start,
      breakdown,
      idemKey,
      couponId: coupon ? coupon.id : null
    });
    if (res.existing) return { created: false, appointment: await presentTx(c, res.row) };

    if (coupon) {
      const cu = await txQuery<{ id: number }>(
        c,
        "UPDATE coupons SET used_at = now(), appointment_id = $2 WHERE id = $1 AND used_at IS NULL RETURNING id",
        [coupon.id, res.row.id]
      );
      if (!cu[0]) throw new ApiError(409, "coupon_used");
    }
    return { created: true, appointment: await presentTx(c, res.row) };
  });
}

// 列表（第二实现）：一条 SQL 用 LEFT JOIN 聚合加项 + 窗口计数取总数；
// 仅当结果为空时才补一条 COUNT 查询（整条请求 ≤3 条 SQL，无 N+1）。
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

  type Row = AppointmentRow & {
    package_code: string;
    package_name: string;
    duration_hours: number;
    total_count: number;
    addon_ids: number[] | null;
  };
  const rows = await query<Row>(
    `SELECT a.*, p.code AS package_code, p.name AS package_name, p.duration_hours,
            COUNT(*) OVER ()::int AS total_count,
            COALESCE(
              array_agg(ad.addon_id ORDER BY ad.addon_id) FILTER (WHERE ad.addon_id IS NOT NULL),
              '{}'::int[]
            ) AS addon_ids
     FROM appointments a
     JOIN service_packages p ON p.id = a.package_id
     LEFT JOIN appointment_addons ad ON ad.appointment_id = a.id
     WHERE ${where.join(" AND ")}
     GROUP BY a.id, p.code, p.name, p.duration_hours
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
  const items = rows.map((r) =>
    present(
      r,
      { code: r.package_code, name: r.package_name, duration_hours: r.duration_hours },
      (r.addon_ids ?? []).map((x) => Number(x))
    )
  );
  return { items, total, page, page_size: pageSize };
}

export async function getAppointment(dealer: Dealer, id: number) {
  type Row = AppointmentRow & {
    package_code: string;
    package_name: string;
    duration_hours: number;
    addon_ids: number[] | null;
  };
  const rows = await query<Row>(
    `SELECT a.*, p.code AS package_code, p.name AS package_name, p.duration_hours,
            COALESCE(
              (SELECT array_agg(x.addon_id ORDER BY x.addon_id) FROM appointment_addons x WHERE x.appointment_id = a.id),
              '{}'::int[]
            ) AS addon_ids
     FROM appointments a JOIN service_packages p ON p.id = a.package_id
     WHERE a.id = $1 AND a.dealer_id = $2`,
    [id, dealer.id]
  );
  if (!rows[0]) throw new ApiError(404, "appointment_not_found");
  const r = rows[0];
  return present(
    r,
    { code: r.package_code, name: r.package_name, duration_hours: r.duration_hours },
    (r.addon_ids ?? []).map((x) => Number(x))
  );
}

// 取消（轮次一至三）：锁门店行 → 锁预约行 → 分档扣费 → 记退款流水 → 逐格叫候补。
// 占用按预约状态现算：状态置 cancelled 即释放；已取消的重复/并发请求回放原退款额。
export async function cancelAppointment(dealer: Dealer, id: number) {
  return await withTx(async (c) => {
    await lockDealer(c, dealer.id);
    const rows = await txQuery<AppointmentRow>(
      c,
      "SELECT * FROM appointments WHERE id = $1 AND dealer_id = $2 FOR UPDATE",
      [id, dealer.id]
    );
    const appt = rows[0];
    if (!appt) throw new ApiError(404, "appointment_not_found");
    if (appt.status === "cancelled") {
      return {
        id: Number(appt.id),
        status: "cancelled",
        refund_cents: appt.refunded_cents,
        replayed: true
      };
    }
    if (appt.status !== "confirmed") throw new ApiError(409, "invalid_state");

    const startDate = new Date(appt.start_at as string);
    const prior = await rescheduleFeesPaid(c, appt.id);
    const { fee, refund } = cancelAmounts(startDate, new Date(), appt.payable_cents, prior);

    await txQuery(
      c,
      "UPDATE appointments SET status = 'cancelled', refunded_cents = $2 WHERE id = $1",
      [appt.id, refund]
    );
    await recordMoney(c, appt.id, "refund", refund, `refund#${appt.id}`);

    const durHours = Math.round(
      (new Date(appt.end_at as string).getTime() - startDate.getTime()) / HOUR_MS
    );
    for (const cell of slotCells(startDate, durHours)) {
      await offerNextForCell(c, appt.dealer_id, cellStart(cell));
    }
    return {
      id: Number(appt.id),
      status: "cancelled",
      refund_cents: refund,
      cancel_fee_cents: fee,
      prior_fee_cents: prior,
      payable_cents: appt.payable_cents
    };
  });
}

// 改期（轮次一+二）：锁门店行后校验新时段每格占用（排除自身），任一格满即 409 且原时段不动；
// 首改免费，第 2 次起每次扣实付 10% 记改期费；改期空出的格不触发候补叫号。
export async function rescheduleAppointment(dealer: Dealer, id: number, body: Record<string, any>) {
  const newStart = parseStartAt(body.start_at);
  if (!newStart) throw new ApiError(422, "invalid_start_at");
  return await withTx(async (c) => {
    await lockDealer(c, dealer.id);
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
    const oldStart = new Date(appt.start_at as string);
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
    const ownId = Number(appt.id);
    await assertCellsAvailable(c, dealer.id, dealer.slot_capacity, newCells, ownId);

    const newEnd = new Date(newStart.getTime() + dur * HOUR_MS);
    const newCount = appt.reschedule_count + 1;
    let fee = 0;
    if (appt.reschedule_count >= 1) {
      fee = pctOf(appt.payable_cents, 10);
      await recordMoney(c, appt.id, "reschedule_fee", fee, `resched#${appt.id}#${newCount}`);
    }
    const bay = await pickBay(c, dealer.id, newStart, newEnd, ownId);
    const upd = await txQuery<AppointmentRow>(
      c,
      `UPDATE appointments SET start_at = $2, end_at = $3, bay_id = $4, reschedule_count = $5
       WHERE id = $1 RETURNING *`,
      [appt.id, newStart.toISOString(), newEnd.toISOString(), bay, newCount]
    );
    return { ...(await presentTx(c, upd[0])), fee_cents: fee };
  });
}

// 爽约（轮次三）：已开始的 confirmed 才可标；扣 20 分写信用流水（dedupe 唯一），重复标幂等。
export async function noShowAppointment(dealer: Dealer, id: number) {
  return await withTx(async (c) => {
    await lockDealer(c, dealer.id);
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
    if (new Date(appt.start_at as string).getTime() > Date.now()) {
      throw new ApiError(409, "not_started");
    }

    await txQuery(c, "UPDATE appointments SET status = 'no_show' WHERE id = $1", [appt.id]);
    const ins = await txQuery<{ id: number }>(
      c,
      `INSERT INTO credit_ledger (customer_id, delta, reason, dedupe_key)
       VALUES ($1, -20, 'no_show', $2) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
      [appt.customer_id, `noshow#${appt.id}`]
    );
    if (ins.length) {
      await txQuery(c, "UPDATE customers SET credit_score = GREATEST(credit_score - 20, 0) WHERE id = $1", [
        appt.customer_id
      ]);
    }
    const cust = (
      await txQuery<CustomerRow>(c, "SELECT * FROM customers WHERE id = $1", [appt.customer_id])
    )[0];
    return {
      id: Number(appt.id),
      status: "no_show",
      credit_delta: -20,
      credit_score: cust.credit_score
    };
  });
}

// 供路由引用的时间格式化（避免各路由重复实现）
export { iso };
