// 轮次二 10 例——计价与取消：
// 逐项明细 / 会员折扣 / 优惠券 / 四舍五入到分 / 三档取消费 / 改期费 / 退款上限 / 取消幂等。
import { beforeAll, describe, expect, it } from "vitest";
import {
  D1, HOUR_MS,
  addCoupon, book, get, getSlots, hourFloor, makeCustomer, nextHourAfter, patch,
  post, remainingOf, roundPct, shiftAppointmentStart, slotIso, sqlQuery
} from "./harness.mts";

type Pkg = { id: number; code: string; duration_hours: number; labor_rate_cents: number; base_parts_cents: number };
type Addon = { id: number; code: string; price_cents: number };
const PKG: Record<string, Pkg> = {};
const ADD: Record<string, Addon> = {};

beforeAll(async () => {
  const p = await get("/api/packages");
  expect(p.status).toBe(200);
  for (const x of p.body as Pkg[]) PKG[x.code] = x;
  const a = await get("/api/addons");
  expect(a.status).toBe(200);
  for (const x of a.body as Addon[]) ADD[x.code] = x;
});

describe("轮次二：计价与取消", () => {
  it("r2-1 逐项明细：工时费（时长×单价）＋套餐配件＋加项逐项列出，合计等于小计", async () => {
    const pkg = PKG["PKG-05"];
    const addonA = ADD["ADD-09"];
    const addonB = ADD["ADD-26"];
    const c = await makeCustomer("regular");
    const r = await book(D1, c.phone, pkg.id, "2027-04-01T09:00:00.000Z", { addonIds: [addonA.id, addonB.id] });
    expect(r.status).toBe(201);

    const b = r.body.breakdown;
    const labor = b.items.find((i: any) => i.kind === "labor");
    expect(labor).toMatchObject({
      qty: pkg.duration_hours,
      unit_cents: pkg.labor_rate_cents,
      subtotal_cents: pkg.duration_hours * pkg.labor_rate_cents
    });
    const part = b.items.find((i: any) => i.kind === "part");
    expect(part).toMatchObject({
      qty: 1,
      unit_cents: pkg.base_parts_cents,
      subtotal_cents: pkg.base_parts_cents
    });
    const adds = b.items.filter((i: any) => i.kind === "addon");
    expect(adds.length).toBe(2);
    expect(adds.map((x: any) => x.code).sort()).toEqual(["ADD-09", "ADD-26"].sort());
    for (const x of adds) expect(x.subtotal_cents).toBe(x.unit_cents * x.qty);

    const expectSubtotal =
      pkg.duration_hours * pkg.labor_rate_cents + pkg.base_parts_cents + addonA.price_cents + addonB.price_cents;
    expect(b.subtotal_cents).toBe(expectSubtotal);
    expect(b.items.reduce((s: number, i: any) => s + i.subtotal_cents, 0)).toBe(expectSubtotal);
    expect(b.payable_cents).toBe(expectSubtotal);
    expect(r.body.payable_cents).toBe(expectSubtotal);
    expect(r.body.amount_cents).toBe(expectSubtotal);
    expect(r.body.addon_ids).toEqual([addonA.id, addonB.id].sort((x, y) => x - y));
  });

  it("r2-2 会员折扣按等级：普通 100% / 银 95% / 金 90% / 钻 85%", async () => {
    const pkg = PKG["PKG-01"]; // 18000*1 + 22000 = 40000
    const subtotal = pkg.duration_hours * pkg.labor_rate_cents + pkg.base_parts_cents;
    expect(subtotal).toBe(40000);
    const cases: [string, number][] = [
      ["regular", 40000],
      ["silver", 38000],
      ["gold", 36000],
      ["platinum", 34000]
    ];
    for (let i = 0; i < cases.length; i++) {
      const [level, payable] = cases[i];
      const c = await makeCustomer(level);
      const r = await book(D1, c.phone, pkg.id, slotIso("2027-04-02", 9 + i));
      expect(r.status).toBe(201);
      expect(r.body.payable_cents).toBe(payable);
      expect(r.body.breakdown.member_discount_cents).toBe(subtotal - payable);
      expect(r.body.breakdown.coupon_discount_cents).toBe(0);
      expect(r.body.breakdown.payable_cents).toBe(payable);
    }
  });

  it("r2-3 优惠券：会员折扣后套用、百分比封顶、满减、一次性且仅限本人", async () => {
    const pkg = PKG["PKG-01"]; // 40000
    const gold = await makeCustomer("gold");
    await addCoupon("T2-3-P30", "percent", 30, 5000, gold.id);
    const r = await book(D1, gold.phone, pkg.id, "2027-04-03T09:00:00.000Z", { couponCode: "T2-3-P30" });
    expect(r.status).toBe(201);
    // 会员后 36000，30% = 10800 但封顶 5000
    expect(r.body.breakdown.member_discount_cents).toBe(4000);
    expect(r.body.breakdown.coupon_discount_cents).toBe(5000);
    expect(r.body.payable_cents).toBe(31000);
    expect(r.body.coupon_id).toBeGreaterThan(0);

    const used = await sqlQuery<{ used_at: string | null; appointment_id: string | null }>(
      "SELECT used_at, appointment_id FROM coupons WHERE code = 'T2-3-P30'"
    );
    expect(used[0].used_at).not.toBeNull();
    expect(Number(used[0].appointment_id)).toBe(r.body.id);

    // 一次性：再用 → 409 coupon_used
    const reuse = await book(D1, gold.phone, pkg.id, "2027-04-03T10:00:00.000Z", { couponCode: "T2-3-P30" });
    expect(reuse.status).toBe(409);
    expect(reuse.body.error).toBe("coupon_used");

    // 仅限本人：他人用金卡客户的券 → 403
    await addCoupon("T2-3-OWN", "amount", 8000, null, gold.id);
    const other = await makeCustomer("regular");
    const steal = await book(D1, other.phone, pkg.id, "2027-04-03T11:00:00.000Z", { couponCode: "T2-3-OWN" });
    expect(steal.status).toBe(403);
    expect(steal.body.error).toBe("coupon_not_yours");

    // 不存在的券 → 404
    const missing = await book(D1, other.phone, pkg.id, "2027-04-03T12:00:00.000Z", { couponCode: "NO-SUCH" });
    expect(missing.status).toBe(404);

    // 满减券：银卡 40000→38000，再减 8000 → 30000
    const silver = await makeCustomer("silver");
    await addCoupon("T2-3-A8", "amount", 8000, null, silver.id);
    const r2 = await book(D1, silver.phone, pkg.id, "2027-04-03T13:00:00.000Z", { couponCode: "T2-3-A8" });
    expect(r2.status).toBe(201);
    expect(r2.body.breakdown.coupon_discount_cents).toBe(8000);
    expect(r2.body.payable_cents).toBe(30000);
  });

  it("r2-4 四舍五入到分：金卡 90% 的 51505 → 46355（半分进位），券折扣同样进位", async () => {
    const pkg = PKG["PKG-01"]; // 40000
    const addon = ADD["ADD-26"]; // 11505
    const subtotal = pkg.duration_hours * pkg.labor_rate_cents + pkg.base_parts_cents + addon.price_cents;
    expect(subtotal).toBe(51505);

    const gold = await makeCustomer("gold");
    await addCoupon("T2-4-R15", "percent", 15, null, gold.id);
    const r = await book(D1, gold.phone, pkg.id, "2027-04-04T09:00:00.000Z", {
      addonIds: [addon.id],
      couponCode: "T2-4-R15"
    });
    expect(r.status).toBe(201);
    // 51505 × 90% = 46354.5 → 进位 46355（截断/浮点误差会得 46354）
    expect(r.body.breakdown.member_discount_cents).toBe(51505 - 46355);
    // 46355 × 15% = 6953.25 → 6953
    expect(r.body.breakdown.coupon_discount_cents).toBe(6953);
    expect(r.body.payable_cents).toBe(46355 - 6953);
    expect(r.body.payable_cents).toBe(39402);
    expect(r.body.breakdown.payable_cents).toBe(39402);
  });

  it("r2-5 距开始 24 小时以上取消全额退：refund == payable 且记一条退款流水", async () => {
    const c = await makeCustomer("regular");
    const r = await book(D1, c.phone, PKG["PKG-01"].id, "2027-04-10T10:00:00.000Z");
    expect(r.status).toBe(201);
    const P = r.body.payable_cents;

    const cancel = await post(`/api/appointments/${r.body.id}/cancel`, {}, { dealer: D1 });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe("cancelled");
    expect(cancel.body.refund_cents).toBe(P);

    const led = await sqlQuery<{ kind: string; amount_cents: number }>(
      "SELECT kind, amount_cents FROM money_ledger WHERE appointment_id = $1",
      [r.body.id]
    );
    expect(led.length).toBe(1);
    expect(led[0].kind).toBe("refund");
    expect(led[0].amount_cents).toBe(P);

    const ap = await sqlQuery<{ status: string; refunded_cents: number }>(
      "SELECT status, refunded_cents FROM appointments WHERE id = $1",
      [r.body.id]
    );
    expect(ap[0].status).toBe("cancelled");
    expect(ap[0].refunded_cents).toBe(P);
  });

  it("r2-6 距开始 2–24 小时取消扣 20%：38000 → 退 30400", async () => {
    const c = await makeCustomer("regular");
    const pkg = PKG["PKG-03"]; // 20000 + 18000 = 38000
    const r = await book(D1, c.phone, pkg.id, "2027-04-11T10:00:00.000Z");
    expect(r.status).toBe(201);
    const P = r.body.payable_cents;
    expect(P).toBe(38000);

    // 拨到 now+4~5 小时之间（落在 2–24 小时档）
    const newStart = hourFloor(Date.now() + 5 * HOUR_MS);
    await shiftAppointmentStart(r.body, newStart);

    const cancel = await post(`/api/appointments/${r.body.id}/cancel`, {}, { dealer: D1 });
    expect(cancel.status).toBe(200);
    expect(cancel.body.cancel_fee_cents).toBe(roundPct(P, 20)); // 7600
    expect(cancel.body.refund_cents).toBe(30400);

    const led = await sqlQuery<{ amount_cents: number }>(
      "SELECT amount_cents FROM money_ledger WHERE appointment_id = $1 AND kind = 'refund'",
      [r.body.id]
    );
    expect(led.length).toBe(1);
    expect(led[0].amount_cents).toBe(30400);
  });

  it("r2-7 距开始 2 小时内取消扣 50%：38000 → 退 19000", async () => {
    const c = await makeCustomer("regular");
    const pkg = PKG["PKG-03"];
    const r = await book(D1, c.phone, pkg.id, "2027-04-12T10:00:00.000Z");
    expect(r.status).toBe(201);
    const P = r.body.payable_cents;
    expect(P).toBe(38000);

    // 拨到 (now+20min, now+80min] 的整点（落在 2 小时内档）
    const newStart = nextHourAfter(Date.now() + 20 * 60000);
    await shiftAppointmentStart(r.body, newStart);

    const cancel = await post(`/api/appointments/${r.body.id}/cancel`, {}, { dealer: D1 });
    expect(cancel.status).toBe(200);
    expect(cancel.body.cancel_fee_cents).toBe(roundPct(P, 50)); // 19000
    expect(cancel.body.refund_cents).toBe(19000);

    const ap = await sqlQuery<{ refunded_cents: number }>(
      "SELECT refunded_cents FROM appointments WHERE id = $1",
      [r.body.id]
    );
    expect(ap[0].refunded_cents).toBe(19000);
  });

  it("r2-8 改期首免、再改扣 10%：三次改约记两笔改期费", async () => {
    const c = await makeCustomer("regular");
    const r = await book(D1, c.phone, PKG["PKG-01"].id, "2027-04-13T09:00:00.000Z");
    expect(r.status).toBe(201);
    const P = r.body.payable_cents; // 40000
    const id = r.body.id;

    const m1 = await patch(`/api/appointments/${id}/reschedule`, { start_at: "2027-04-13T10:00:00.000Z" }, { dealer: D1 });
    expect(m1.status).toBe(200);
    expect(m1.body.reschedule_count).toBe(1);
    expect(m1.body.fee_cents).toBe(0);

    const m2 = await patch(`/api/appointments/${id}/reschedule`, { start_at: "2027-04-13T11:00:00.000Z" }, { dealer: D1 });
    expect(m2.status).toBe(200);
    expect(m2.body.reschedule_count).toBe(2);
    expect(m2.body.fee_cents).toBe(roundPct(P, 10)); // 4000

    const m3 = await patch(`/api/appointments/${id}/reschedule`, { start_at: "2027-04-13T12:00:00.000Z" }, { dealer: D1 });
    expect(m3.status).toBe(200);
    expect(m3.body.reschedule_count).toBe(3);
    expect(m3.body.fee_cents).toBe(4000);

    const fees = await sqlQuery<{ amount_cents: number; dedupe_key: string }>(
      "SELECT amount_cents, dedupe_key FROM money_ledger WHERE appointment_id = $1 AND kind = 'reschedule_fee' ORDER BY id",
      [id]
    );
    expect(fees.length).toBe(2);
    expect(fees.map((f) => f.amount_cents)).toEqual([4000, 4000]);
    expect(new Set(fees.map((f) => f.dedupe_key)).size).toBe(2);
  });

  it("r2-9 累计退款不超实付：先扣改期费再取消费，退款取整后不为负", async () => {
    // 场景 A：金卡 PKG-03 34200；改约两次（第二次扣 3420）；2 小时内取消（扣 17100）→ 退 13680
    const gold = await makeCustomer("gold");
    const a = await book(D1, gold.phone, PKG["PKG-03"].id, "2027-04-14T09:00:00.000Z");
    expect(a.status).toBe(201);
    expect(a.body.payable_cents).toBe(34200);
    const P = a.body.payable_cents;
    expect((await patch(`/api/appointments/${a.body.id}/reschedule`, { start_at: "2027-04-14T10:00:00.000Z" }, { dealer: D1 })).status).toBe(200);
    expect((await patch(`/api/appointments/${a.body.id}/reschedule`, { start_at: "2027-04-14T11:00:00.000Z" }, { dealer: D1 })).status).toBe(200);
    await shiftAppointmentStart(
      { id: a.body.id, dealer_id: a.body.dealer_id, start_at: "2027-04-14T11:00:00.000Z", end_at: "2027-04-14T12:00:00.000Z" },
      nextHourAfter(Date.now() + 20 * 60000)
    );
    const ca = await post(`/api/appointments/${a.body.id}/cancel`, {}, { dealer: D1 });
    expect(ca.status).toBe(200);
    const expectedRefundA = P - roundPct(P, 50) - roundPct(P, 10); // 34200 - 17100 - 3420
    expect(expectedRefundA).toBe(13680);
    expect(ca.body.refund_cents).toBe(expectedRefundA);

    const sumsA = await sqlQuery<{ refund: number; fee: number }>(
      `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE kind='refund'),0)::int AS refund,
              COALESCE(SUM(amount_cents) FILTER (WHERE kind='reschedule_fee'),0)::int AS fee
       FROM money_ledger WHERE appointment_id = $1`,
      [a.body.id]
    );
    expect(sumsA[0].refund).toBe(13680);
    expect(sumsA[0].refund).toBeLessThanOrEqual(P);
    // 守恒：退款 + 取消费 + 改期费 == 实付
    expect(sumsA[0].refund + roundPct(P, 50) + sumsA[0].fee).toBe(P);

    // 场景 B：普通 PKG-03 38000；改约 8 次扣 7×3800=26600；2 小时内取消再扣 19000 → 退款封底为 0
    const reg = await makeCustomer("regular");
    const b = await book(D1, reg.phone, PKG["PKG-03"].id, "2027-04-15T09:00:00.000Z");
    expect(b.status).toBe(201);
    const PB = b.body.payable_cents;
    expect(PB).toBe(38000);
    let cur = "2027-04-15T09:00:00.000Z";
    for (let h = 10; h <= 17; h++) {
      const nxt = `2027-04-15T${String(h).padStart(2, "0")}:00:00.000Z`;
      const mv = await patch(`/api/appointments/${b.body.id}/reschedule`, { start_at: nxt }, { dealer: D1 });
      expect(mv.status).toBe(200);
      cur = nxt;
    }
    await shiftAppointmentStart(
      { id: b.body.id, dealer_id: b.body.dealer_id, start_at: cur, end_at: new Date(Date.parse(cur) + HOUR_MS).toISOString() },
      nextHourAfter(Date.now() + 20 * 60000)
    );
    const cb = await post(`/api/appointments/${b.body.id}/cancel`, {}, { dealer: D1 });
    expect(cb.status).toBe(200);
    expect(cb.body.refund_cents).toBe(0);
    const sumsB = await sqlQuery<{ refund: number }>(
      "SELECT COALESCE(SUM(amount_cents),0)::int AS refund FROM money_ledger WHERE appointment_id = $1 AND kind = 'refund'",
      [b.body.id]
    );
    expect(sumsB[0].refund).toBe(0);
    expect(sumsB[0].refund).toBeLessThanOrEqual(PB);
    const apB = await sqlQuery<{ refunded_cents: number }>(
      "SELECT refunded_cents FROM appointments WHERE id = $1",
      [b.body.id]
    );
    expect(apB[0].refunded_cents).toBe(0);
  });

  it("r2-10 取消幂等：重复/并发取消退款只记一次、时段只释放一次", async () => {
    const c = await makeCustomer("silver");
    const date = "2027-04-16";
    const r = await book(D1, c.phone, PKG["PKG-01"].id, slotIso(date, 9));
    expect(r.status).toBe(201);
    const P = r.body.payable_cents; // 38000
    expect(P).toBe(38000);
    const id = r.body.id;

    let sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 9)).toBe(1);

    const first = await post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 });
    expect(first.status).toBe(200);
    expect(first.body.refund_cents).toBe(P);
    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 9)).toBe(2); // 释放一次后回到满容量

    // 顺序重复两次 + 并发三次
    const r1 = await post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 });
    const r2 = await post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 });
    const conc = await Promise.all([
      post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 }),
      post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 }),
      post(`/api/appointments/${id}/cancel`, {}, { dealer: D1 })
    ]);
    for (const x of [r1, r2, ...conc]) {
      expect(x.status).toBe(200);
      expect(x.body.refund_cents).toBe(P);
    }

    const led = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM money_ledger WHERE appointment_id = $1 AND kind = 'refund'",
      [id]
    );
    expect(led[0].n).toBe(1);

    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 9)).toBe(2); // 没有被重复释放成 3

    const ap = await sqlQuery<{ refunded_cents: number; status: string }>(
      "SELECT refunded_cents, status FROM appointments WHERE id = $1",
      [id]
    );
    expect(ap[0].status).toBe("cancelled");
    expect(ap[0].refunded_cents).toBe(P);
  });
});
