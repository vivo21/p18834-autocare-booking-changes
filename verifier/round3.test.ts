// 轮次三 8 例——候补递补、信用分与月度对账：
// 候补序号 / 取消只叫下一位 / 15 分钟确认窗过期作废 / 并发取消只递补一人 /
// 爽约扣分幂等 / 低信用禁约热门时段 / 对账 CSV 逐字节 / 同格重复递补只计一次。
import { beforeAll, describe, expect, it } from "vitest";
import {
  D1, D2, D3, D4, HOUR_MS,
  book, get, getSlots, hourFloor, makeCustomer, patch, post, remainingOf,
  shiftAppointmentStart, slotIso, sqlQuery
} from "./harness.mts";

type Pkg = { id: number; code: string; duration_hours: number; labor_rate_cents: number; base_parts_cents: number };
const PKG: Record<string, Pkg> = {};

beforeAll(async () => {
  const p = await get("/api/packages");
  expect(p.status).toBe(200);
  for (const x of p.body as Pkg[]) PKG[x.code] = x;
});

type WlEntry = {
  id: number; seq: number; status: string; customer_id: number; phone?: string;
  offered_at: string | null; expires_at: string | null; appointment_id: number | null;
};

async function listWaitlist(dealer: string, startAt: string): Promise<WlEntry[]> {
  const r = await get(`/api/waitlist?start_at=${encodeURIComponent(startAt)}`, { dealer });
  expect(r.status).toBe(200);
  return r.body as WlEntry[];
}

async function joinWaitlist(dealer: string, phone: string, packageId: number, startAt: string) {
  return post("/api/waitlist", { phone, package_id: packageId, start_at: startAt }, { dealer });
}

describe("轮次三：候补、信用分与月度对账", () => {
  it("r3-1 候补序号按序：同一格三人候补得 seq 1/2/3，按序返回，空位格不可候补", async () => {
    const date = "2027-05-03";
    const start = slotIso(date, 10);
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    expect((await book(D1, c1.phone, PKG["PKG-01"].id, start)).status).toBe(201);
    expect((await book(D1, c2.phone, PKG["PKG-01"].id, start)).status).toBe(201);

    const c3 = await makeCustomer();
    const c4 = await makeCustomer();
    const c5 = await makeCustomer();
    const w1 = await joinWaitlist(D1, c3.phone, PKG["PKG-01"].id, start);
    expect(w1.status).toBe(201);
    expect(w1.body.seq).toBe(1);
    expect(w1.body.status).toBe("waiting");
    const w2 = await joinWaitlist(D1, c4.phone, PKG["PKG-01"].id, start);
    expect(w2.status).toBe(201);
    expect(w2.body.seq).toBe(2);
    const w3 = await joinWaitlist(D1, c5.phone, PKG["PKG-01"].id, start);
    expect(w3.status).toBe(201);
    expect(w3.body.seq).toBe(3);

    const list = await listWaitlist(D1, start);
    expect(list.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(list.map((e) => e.customer_id)).toEqual([c3.id, c4.id, c5.id]);
    expect(list.map((e) => e.status)).toEqual(["waiting", "waiting", "waiting"]);

    // 未满的格不可候补 → 409 slot_available
    const free = await joinWaitlist(D1, c3.phone, PKG["PKG-01"].id, slotIso(date, 11));
    expect(free.status).toBe(409);
    expect(free.body.error).toBe("slot_available");
  });

  it("r3-2 取消释放只叫下一位：只把 seq 最小的 waiting 置为 offered，15 分钟窗", async () => {
    const date = "2027-05-04";
    const start = slotIso(date, 10);
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const a1 = await book(D1, c1.phone, PKG["PKG-01"].id, start);
    expect(a1.status).toBe(201);
    expect((await book(D1, c2.phone, PKG["PKG-01"].id, start)).status).toBe(201);

    const c3 = await makeCustomer();
    const c4 = await makeCustomer();
    expect((await joinWaitlist(D1, c3.phone, PKG["PKG-01"].id, start)).status).toBe(201);
    expect((await joinWaitlist(D1, c4.phone, PKG["PKG-01"].id, start)).status).toBe(201);

    const cancel = await post(`/api/appointments/${a1.body.id}/cancel`, {}, { dealer: D1 });
    expect(cancel.status).toBe(200);

    const list = await listWaitlist(D1, start);
    expect(list.length).toBe(2);
    const first = list[0];
    const second = list[1];
    expect(first.seq).toBe(1);
    expect(first.status).toBe("offered");
    expect(first.offered_at).not.toBeNull();
    expect(first.expires_at).not.toBeNull();
    expect(Date.parse(first.expires_at!) - Date.parse(first.offered_at!)).toBe(15 * 60000);
    expect(second.seq).toBe(2);
    expect(second.status).toBe("waiting");
    expect(second.offered_at).toBeNull();
    expect(second.expires_at).toBeNull();
  });

  it("r3-3 递补 15 分钟确认窗过期作废：sweep 让过期名额顺延给下一位，过期名额确认被拒", async () => {
    const date = "2027-05-05";
    const start = slotIso(date, 10);
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const a1 = await book(D1, c1.phone, PKG["PKG-01"].id, start);
    expect(a1.status).toBe(201);
    expect((await book(D1, c2.phone, PKG["PKG-01"].id, start)).status).toBe(201);
    const c3 = await makeCustomer();
    const c4 = await makeCustomer();
    const w1 = await joinWaitlist(D1, c3.phone, PKG["PKG-01"].id, start);
    const w2 = await joinWaitlist(D1, c4.phone, PKG["PKG-01"].id, start);
    expect(w1.status).toBe(201);
    expect(w2.status).toBe(201);

    expect((await post(`/api/appointments/${a1.body.id}/cancel`, {}, { dealer: D1 })).status).toBe(200);
    let list = await listWaitlist(D1, start);
    expect(list[0].status).toBe("offered");

    // 把首个名额的确认窗整体拨到 16 分钟前 → 已过期
    await sqlQuery(
      `UPDATE waitlist_entries SET offered_at = offered_at - interval '16 minutes',
         expires_at = expires_at - interval '16 minutes' WHERE id = $1`,
      [w1.body.id]
    );

    const sweep = await post("/api/waitlist/sweep", {});
    expect(sweep.status).toBe(200);
    expect(Array.isArray(sweep.body.expired)).toBe(true);
    expect(sweep.body.expired).toContain(w1.body.id);

    list = await listWaitlist(D1, start);
    expect(list[0].status).toBe("expired");
    expect(list[1].status).toBe("offered");
    expect(Date.parse(list[1].expires_at!) - Date.parse(list[1].offered_at!)).toBe(15 * 60000);

    // 过期名额再确认 → 409
    const late = await post(`/api/waitlist/${w1.body.id}/confirm`, {}, { dealer: D1 });
    expect(late.status).toBe(409);

    // 第二位确认 → 201，落一张生效预约并占住该格
    const cf = await post(`/api/waitlist/${w2.body.id}/confirm`, {}, { dealer: D1 });
    expect(cf.status).toBe(201);
    expect(cf.body.appointment.status).toBe("confirmed");
    expect(cf.body.appointment.customer_id).toBe(c4.id);
    expect(cf.body.appointment.start_at).toBe(start);
    expect(cf.body.entry.status).toBe("confirmed");
    expect(Number(cf.body.entry.appointment_id)).toBe(cf.body.appointment.id);

    const sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 10)).toBe(0);
  });

  it("r3-4 并发取消只递补一人：6 个并发取消同一预约，退款一条、仅 seq 1 被叫号", async () => {
    const date = "2027-05-06";
    const start = slotIso(date, 10);
    const c1 = await makeCustomer();
    const a = await book(D3, c1.phone, PKG["PKG-01"].id, start);
    expect(a.status).toBe(201);
    const c2 = await makeCustomer();
    const c3 = await makeCustomer();
    const w1 = await joinWaitlist(D3, c2.phone, PKG["PKG-01"].id, start);
    const w2 = await joinWaitlist(D3, c3.phone, PKG["PKG-01"].id, start);
    expect(w1.status).toBe(201);
    expect(w2.status).toBe(201);

    const P = a.body.payable_cents;
    const res = await Promise.all(
      Array.from({ length: 6 }, () => post(`/api/appointments/${a.body.id}/cancel`, {}, { dealer: D3 }))
    );
    for (const r of res) {
      expect(r.status).toBe(200);
      expect(r.body.refund_cents).toBe(P);
    }

    const led = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM money_ledger WHERE appointment_id = $1 AND kind = 'refund'",
      [a.body.id]
    );
    expect(led[0].n).toBe(1);

    const list = await listWaitlist(D3, start);
    const offered = list.filter((e) => e.status === "offered");
    expect(offered.length).toBe(1);
    expect(offered[0].seq).toBe(1);
    expect(list.find((e) => e.seq === 2)!.status).toBe("waiting");

    const sl = await getSlots(D3, date);
    expect(remainingOf(sl.body, 10)).toBe(1);
  });

  it("r3-5 爽约扣信用分幂等：同单重复标爽约只扣一次，三次爽约 100→40", async () => {
    const c = await makeCustomer("regular");
    expect(c.credit_score).toBe(100);
    const appts = [];
    for (let i = 0; i < 3; i++) {
      const r = await book(D1, c.phone, PKG["PKG-01"].id, slotIso("2027-05-07", 9 + i));
      expect(r.status).toBe(201);
      appts.push(r.body);
    }
    // 逐单拨到过去（爽约只允许对已开始的预约标记）
    for (const a of appts) {
      await shiftAppointmentStart(a, hourFloor(Date.now() - 6 * HOUR_MS));
    }

    const n1 = await post(`/api/appointments/${appts[0].id}/no-show`, {}, { dealer: D1 });
    expect(n1.status).toBe(200);
    expect(n1.body.status).toBe("no_show");
    expect(n1.body.credit_delta).toBe(-20);
    expect(n1.body.credit_score).toBe(80);

    const n1again = await post(`/api/appointments/${appts[0].id}/no-show`, {}, { dealer: D1 });
    expect(n1again.status).toBe(200);
    expect(n1again.body.credit_score).toBe(80);

    const led1 = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM credit_ledger WHERE customer_id = $1",
      [c.id]
    );
    expect(led1[0].n).toBe(1);

    const n2 = await post(`/api/appointments/${appts[1].id}/no-show`, {}, { dealer: D1 });
    expect(n2.status).toBe(200);
    expect(n2.body.credit_score).toBe(60);
    const n3 = await post(`/api/appointments/${appts[2].id}/no-show`, {}, { dealer: D1 });
    expect(n3.status).toBe(200);
    expect(n3.body.credit_score).toBe(40);

    const cust = await get(`/api/customers/${c.id}`);
    expect(cust.status).toBe(200);
    expect(cust.body.credit_score).toBe(40);
    const led3 = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM credit_ledger WHERE customer_id = $1",
      [c.id]
    );
    expect(led3[0].n).toBe(3);

    // 未开始的预约不可标爽约 → 409
    const fut = await book(D1, c.phone, PKG["PKG-01"].id, "2027-05-08T09:00:00.000Z");
    expect(fut.status).toBe(201);
    const early = await post(`/api/appointments/${fut.body.id}/no-show`, {}, { dealer: D1 });
    expect(early.status).toBe(409);
    expect(early.body.error).toBe("not_started");
    const ledStill = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM credit_ledger WHERE customer_id = $1",
      [c.id]
    );
    expect(ledStill[0].n).toBe(3);
  });

  it("r3-6 分数低于 60 不可约热门时段：北京店 10 点拒、9 点可约，别店热门同样拒", async () => {
    const bad = await makeCustomer("regular");
    const appts = [];
    for (let i = 0; i < 3; i++) {
      const r = await book(D1, bad.phone, PKG["PKG-01"].id, slotIso("2027-05-09", 9 + i));
      expect(r.status).toBe(201);
      appts.push(r.body);
    }
    for (const a of appts) await shiftAppointmentStart(a, hourFloor(Date.now() - 6 * HOUR_MS));
    for (const a of appts) {
      const n = await post(`/api/appointments/${a.id}/no-show`, {}, { dealer: D1 });
      expect(n.status).toBe(200);
    }
    expect((await get(`/api/customers/${bad.id}`)).body.credit_score).toBe(40);

    // 北京店热门 10 点 → 403 low_credit_hot_slot
    const hot = await book(D1, bad.phone, PKG["PKG-01"].id, "2027-05-10T10:00:00.000Z");
    expect(hot.status).toBe(403);
    expect(hot.body.error).toBe("low_credit_hot_slot");

    // 北京店非热门 9 点 → 201
    const normal = await book(D1, bad.phone, PKG["PKG-01"].id, "2027-05-10T09:00:00.000Z");
    expect(normal.status).toBe(201);

    // 上海店热门时段含 9 点 → 403
    const hot2 = await book(D2, bad.phone, PKG["PKG-01"].id, "2027-05-10T09:00:00.000Z");
    expect(hot2.status).toBe(403);

    // 信用分 100 的正常客户可约北京店 10 点
    const good = await makeCustomer("regular");
    const ok = await book(D1, good.phone, PKG["PKG-01"].id, "2027-05-10T10:00:00.000Z");
    expect(ok.status).toBe(201);
  });

  it("r3-7 月度对账 CSV 逐字节：表头、按门店 code 排序、口径与换行完全一致", async () => {
    const M = "2027-11";
    // —— 数据准备（月份内各门店）——
    // 北京：A 完成 / B 银卡取消全退 / C 爽约 / D 金卡改期一次收费
    const cA = await makeCustomer("regular");
    const cB = await makeCustomer("silver");
    const cC = await makeCustomer("regular");
    const cD = await makeCustomer("gold");
    const A = await book(D1, cA.phone, PKG["PKG-01"].id, `${M}-03T09:00:00.000Z`);
    expect(A.status).toBe(201);
    expect(A.body.payable_cents).toBe(40000);
    await sqlQuery("UPDATE appointments SET status='completed' WHERE id=$1", [A.body.id]);

    const B = await book(D1, cB.phone, PKG["PKG-03"].id, `${M}-03T10:00:00.000Z`);
    expect(B.status).toBe(201);
    expect(B.body.payable_cents).toBe(36100);
    const cBcancel = await post(`/api/appointments/${B.body.id}/cancel`, {}, { dealer: D1 });
    expect(cBcancel.status).toBe(200);
    expect(cBcancel.body.refund_cents).toBe(36100);

    const C = await book(D1, cC.phone, PKG["PKG-01"].id, `${M}-03T11:00:00.000Z`);
    expect(C.status).toBe(201);
    await sqlQuery("UPDATE appointments SET status='no_show' WHERE id=$1", [C.body.id]);

    const D = await book(D1, cD.phone, PKG["PKG-01"].id, `${M}-04T10:00:00.000Z`);
    expect(D.status).toBe(201);
    expect(D.body.payable_cents).toBe(36000);
    const d1 = await patch(`/api/appointments/${D.body.id}/reschedule`, { start_at: `${M}-04T11:00:00.000Z` }, { dealer: D1 });
    expect(d1.status).toBe(200);
    const d2 = await patch(`/api/appointments/${D.body.id}/reschedule`, { start_at: `${M}-04T12:00:00.000Z` }, { dealer: D1 });
    expect(d2.status).toBe(200);
    expect(d2.body.fee_cents).toBe(3600);

    // 深圳：E 钻卡大保养，生效
    const cE = await makeCustomer("platinum");
    const E = await book(D4, cE.phone, PKG["PKG-02"].id, `${M}-05T14:00:00.000Z`);
    expect(E.status).toBe(201);
    expect(E.body.amount_cents).toBe(88000);
    expect(E.body.payable_cents).toBe(74800);

    // —— 期望 CSV（独立按口径重算）——
    const header =
      "month,dealer_code,appointments,completed,no_show,cancelled,gross_cents,discount_cents,refund_cents,fee_cents,net_cents";
    // 原价按目录口径独立重算：时长×工时单价 + 套餐配件
    const amt = (code: string) =>
      PKG[code].duration_hours * PKG[code].labor_rate_cents + PKG[code].base_parts_cents;
    // 北京四单：A 普通 PKG-01；B 银卡 PKG-03；C 普通 PKG-01；D 金卡 PKG-01
    const bjGross = amt("PKG-01") + amt("PKG-03") + amt("PKG-01") + amt("PKG-01");
    const bjDiscount =
      (amt("PKG-01") - 40000) + (amt("PKG-03") - 36100) + (amt("PKG-01") - 40000) + (amt("PKG-01") - 36000);
    const bjRefund = 36100;
    const bjFee = 3600;
    const bjNet = bjGross - bjDiscount - bjRefund + bjFee;
    const szGross = amt("PKG-02");
    const szDiscount = szGross - 74800;
    const szNet = szGross - szDiscount;
    const expected =
      [
        header,
        `${M},AC-BJ01,4,1,1,1,${bjGross},${bjDiscount},${bjRefund},${bjFee},${bjNet}`,
        `${M},AC-GZ03,0,0,0,0,0,0,0,0,0`,
        `${M},AC-SH02,0,0,0,0,0,0,0,0,0`,
        `${M},AC-SZ04,1,0,0,0,${szGross},${szDiscount},0,0,${szNet}`
      ].join("\n") + "\n";

    const r = await get(`/api/reports/monthly-reconcile?month=${M}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toContain(`autocare-reconcile-${M}.csv`);
    expect(r.text).toBe(expected);
  });

  it("r3-8 同一格重复递补只计一次：同格同时只保留一个 offered，确认后再取消才顺延下一位", async () => {
    const date = "2027-05-12";
    const start = slotIso(date, 10);
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const a1 = await book(D1, c1.phone, PKG["PKG-01"].id, start);
    const a2 = await book(D1, c2.phone, PKG["PKG-01"].id, start);
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(201);

    const c3 = await makeCustomer();
    const c4 = await makeCustomer();
    const w1 = await joinWaitlist(D1, c3.phone, PKG["PKG-01"].id, start);
    const w2 = await joinWaitlist(D1, c4.phone, PKG["PKG-01"].id, start);
    expect(w1.status).toBe(201);
    expect(w2.status).toBe(201);

    // 取消 a1 → seq1 被叫号
    expect((await post(`/api/appointments/${a1.body.id}/cancel`, {}, { dealer: D1 })).status).toBe(200);
    let list = await listWaitlist(D1, start);
    expect(list[0].status).toBe("offered");
    const offeredAt1 = list[0].offered_at;
    expect(offeredAt1).not.toBeNull();

    // 再取消 a2（同格再释放一席）→ 该格已有 offered，不得再叫 seq2，也不得重写 seq1 的窗口
    expect((await post(`/api/appointments/${a2.body.id}/cancel`, {}, { dealer: D1 })).status).toBe(200);
    list = await listWaitlist(D1, start);
    expect(list.filter((e) => e.status === "offered").length).toBe(1);
    expect(list[0].offered_at).toBe(offeredAt1);
    expect(list[1].status).toBe("waiting");

    // 确认 seq1 → 生成新预约 B（占住一席）
    const cf = await post(`/api/waitlist/${w1.body.id}/confirm`, {}, { dealer: D1 });
    expect(cf.status).toBe(201);
    const B = cf.body.appointment;
    expect(B.status).toBe("confirmed");
    let sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 10)).toBe(1); // 容量 2，B 占 1

    // 取消 B → 再次释放，此时无 offered，seq2 被叫号（seq1 已 confirmed，不会被重复叫）
    expect((await post(`/api/appointments/${B.id}/cancel`, {}, { dealer: D1 })).status).toBe(200);
    list = await listWaitlist(D1, start);
    expect(list[0].status).toBe("confirmed");
    expect(list[1].status).toBe("offered");
    expect(Date.parse(list[1].expires_at!) - Date.parse(list[1].offered_at!)).toBe(15 * 60000);

    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 10)).toBe(2);

    // 同一格任何时刻最多一个 offered（部分唯一索引 + 逻辑双重保证）
    const offeredNow = await sqlQuery<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM waitlist_entries
       WHERE dealer_id = (SELECT id FROM dealers WHERE code = $1) AND start_at = $2::timestamptz AND status = 'offered'`,
      [D1, start]
    );
    expect(offeredNow[0].n).toBe(1);
  });
});
