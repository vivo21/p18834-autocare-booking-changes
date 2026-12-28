// 轮次一 7 例（加上 ui.test.ts 的 u1 共 8 例）——时段容量与跨格：
// 单格满拒约 / 并发防超卖 / 两小时占两格 / 跨日格 / 改约释放 / 取消释放 / 门店容量独立配置。
import { beforeAll, describe, expect, it } from "vitest";
import {
  D1, D2, D3,
  book, get, getSlots, makeCustomer, patch, post, remainingOf, slotIso, sqlQuery
} from "./harness.mts";

type Pkg = { id: number; code: string; duration_hours: number; labor_rate_cents: number; base_parts_cents: number };
const PKG: Record<string, Pkg> = {};

beforeAll(async () => {
  const r = await get("/api/packages");
  expect(r.status).toBe(200);
  for (const p of r.body as Pkg[]) PKG[p.code] = p;
});

describe("轮次一：时段容量与跨格", () => {
  it("r1-1 单格满拒约：容量 2 的格约满后第 3 人 409，且已分配工位", async () => {
    const date = "2027-03-01";
    const start = slotIso(date, 9);
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const c3 = await makeCustomer();

    const a = await book(D1, c1.phone, PKG["PKG-01"].id, start);
    expect(a.status).toBe(201);
    expect(a.body.status).toBe("confirmed");
    expect(Number.isInteger(a.body.bay_id)).toBe(true);

    const b = await book(D1, c2.phone, PKG["PKG-01"].id, start);
    expect(b.status).toBe(201);

    const c = await book(D1, c3.phone, PKG["PKG-01"].id, start);
    expect(c.status).toBe(409);
    expect(c.body.error).toBe("capacity_full");

    // 库里该格生效预约恰好 2 条
    const rows = await sqlQuery<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM appointments
       WHERE dealer_id = (SELECT id FROM dealers WHERE code = $1)
         AND status = 'confirmed' AND start_at = $2::timestamptz`,
      [D1, start]
    );
    expect(rows[0].n).toBe(2);
  });

  it("r1-2 并发抢最后工位只成 1：8 个并发请求恰 1 个 201、其余 409", async () => {
    const date = "2027-03-02";
    const start = slotIso(date, 14);
    const pre = await makeCustomer();
    expect((await book(D1, pre.phone, PKG["PKG-01"].id, start)).status).toBe(201);

    const buyers = [];
    for (let i = 0; i < 8; i++) buyers.push(await makeCustomer());
    const res = await Promise.all(buyers.map((c) => book(D1, c.phone, PKG["PKG-01"].id, start)));

    expect(res.filter((r) => r.status === 201).length).toBe(1);
    expect(res.filter((r) => r.status === 409).length).toBe(7);

    const rows = await sqlQuery<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM appointments
       WHERE dealer_id = (SELECT id FROM dealers WHERE code = $1)
         AND status = 'confirmed' AND start_at = $2::timestamptz`,
      [D1, start]
    );
    expect(rows[0].n).toBe(2);

    const sl = await getSlots(D1, date);
    expect(sl.status).toBe(200);
    expect(remainingOf(sl.body, 14)).toBe(0);
  });

  it("r1-3 两小时占两格：第二格已满则整单 409 且不占第一格", async () => {
    const date = "2027-03-03";
    const cs = [];
    for (let i = 0; i < 4; i++) cs.push(await makeCustomer());

    // 11:00 约满 2 个
    expect((await book(D1, cs[0].phone, PKG["PKG-01"].id, slotIso(date, 11))).status).toBe(201);
    expect((await book(D1, cs[1].phone, PKG["PKG-01"].id, slotIso(date, 11))).status).toBe(201);
    // 10:00 占 1 个
    expect((await book(D1, cs[2].phone, PKG["PKG-01"].id, slotIso(date, 10))).status).toBe(201);

    // 2 小时套餐从 10:00 起覆盖 10、11 两格，11 格已满 → 409
    const bad = await book(D1, cs[3].phone, PKG["PKG-02"].id, slotIso(date, 10));
    expect(bad.status).toBe(409);
    expect(bad.body.error).toBe("capacity_full");

    // 失败整单不得占用：10 格仍余 1，11 格 0
    let sl = await getSlots(D1, date);
    expect(sl.status).toBe(200);
    expect(remainingOf(sl.body, 10)).toBe(1);
    expect(remainingOf(sl.body, 11)).toBe(0);

    // 12、13 两格空 → 2 小时可约，两格各占 1 后各余 1
    const ok2 = await book(D1, cs[3].phone, PKG["PKG-02"].id, slotIso(date, 12));
    expect(ok2.status).toBe(201);
    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 12)).toBe(1);
    expect(remainingOf(sl.body, 13)).toBe(1);
  });

  it("r1-4 跨日时段：24h 门店 23:00 起 2 小时占跨两日的两格并可拒约", async () => {
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();
    const c3 = await makeCustomer();

    const a = await book(D3, c1.phone, PKG["PKG-02"].id, "2027-03-04T23:00:00.000Z");
    expect(a.status).toBe(201);
    expect(a.body.start_at).toBe("2027-03-04T23:00:00.000Z");
    expect(a.body.end_at).toBe("2027-03-05T01:00:00.000Z");

    const d4 = await getSlots(D3, "2027-03-04");
    expect(d4.status).toBe(200);
    expect(remainingOf(d4.body, 23)).toBe(0);
    const d5 = await getSlots(D3, "2027-03-05");
    expect(remainingOf(d5.body, 0)).toBe(0);

    // 次日 00:00 起再约 2 小时会占到已满的 00 格 → 409
    expect((await book(D3, c2.phone, PKG["PKG-02"].id, "2027-03-05T00:00:00.000Z")).status).toBe(409);
    // 01:00 起 1 小时仍空闲
    expect((await book(D3, c3.phone, PKG["PKG-01"].id, "2027-03-05T01:00:00.000Z")).status).toBe(201);

    // 普通门店（营业 9..17）17:00 起 2 小时越出营业时段 → 422
    const bad = await book(D1, c1.phone, PKG["PKG-02"].id, "2027-03-04T17:00:00.000Z");
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("outside_slot_hours");
  });

  it("r1-5 改约：目标格满 409 且原格不动；改到空格后释放原格", async () => {
    const date = "2027-03-06";
    const cs = [];
    for (let i = 0; i < 4; i++) cs.push(await makeCustomer());

    // 10:00 约满
    expect((await book(D1, cs[0].phone, PKG["PKG-01"].id, slotIso(date, 10))).status).toBe(201);
    expect((await book(D1, cs[1].phone, PKG["PKG-01"].id, slotIso(date, 10))).status).toBe(201);
    // A 在 09:00
    const a = await book(D1, cs[2].phone, PKG["PKG-01"].id, slotIso(date, 9));
    expect(a.status).toBe(201);

    // 改到已满的 10:00 → 409
    const bad = await patch(`/api/appointments/${a.body.id}/reschedule`, { start_at: slotIso(date, 10) }, { dealer: D1 });
    expect(bad.status).toBe(409);

    let sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 9)).toBe(1);
    expect(remainingOf(sl.body, 10)).toBe(0);
    const still = await get(`/api/appointments/${a.body.id}`, { dealer: D1 });
    expect(still.body.start_at).toBe(slotIso(date, 9));

    // 改到空闲的 11:00 → 200，原 09:00 格释放
    const ok = await patch(`/api/appointments/${a.body.id}/reschedule`, { start_at: slotIso(date, 11) }, { dealer: D1 });
    expect(ok.status).toBe(200);
    expect(ok.body.start_at).toBe(slotIso(date, 11));
    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 9)).toBe(2);
    expect(remainingOf(sl.body, 11)).toBe(1);

    // 释放出来的 09:00 可被别人约走
    expect((await book(D1, cs[3].phone, PKG["PKG-01"].id, slotIso(date, 9))).status).toBe(201);
  });

  it("r1-6 取消释放原格：取消后余位回升且可被再约", async () => {
    const date = "2027-03-07";
    const start = slotIso(date, 15);
    const cs = [];
    for (let i = 0; i < 4; i++) cs.push(await makeCustomer());

    const a = await book(D1, cs[0].phone, PKG["PKG-01"].id, start);
    expect(a.status).toBe(201);
    expect((await book(D1, cs[1].phone, PKG["PKG-01"].id, start)).status).toBe(201);
    let sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 15)).toBe(0);

    const cancel = await post(`/api/appointments/${a.body.id}/cancel`, {}, { dealer: D1 });
    expect(cancel.status).toBe(200);
    sl = await getSlots(D1, date);
    expect(remainingOf(sl.body, 15)).toBe(1);

    expect((await book(D1, cs[2].phone, PKG["PKG-01"].id, start)).status).toBe(201);
    expect((await book(D1, cs[3].phone, PKG["PKG-01"].id, start)).status).toBe(409);
  });

  it("r1-7 门店容量独立配置：广州店容量 1 约满即拒，上海店容量 3 可约 3 人", async () => {
    const date = "2027-03-08";
    const c1 = await makeCustomer();
    const c2 = await makeCustomer();

    expect((await book(D3, c1.phone, PKG["PKG-01"].id, slotIso(date, 10))).status).toBe(201);
    const d3full = await book(D3, c2.phone, PKG["PKG-01"].id, slotIso(date, 10));
    expect(d3full.status).toBe(409);

    for (let i = 0; i < 3; i++) {
      const c = await makeCustomer();
      expect((await book(D2, c.phone, PKG["PKG-01"].id, slotIso(date, 10))).status).toBe(201);
    }
    const c4 = await makeCustomer();
    const d2full = await book(D2, c4.phone, PKG["PKG-01"].id, slotIso(date, 10));
    expect(d2full.status).toBe(409);
    expect(d2full.body.error).toBe("capacity_full");
  });
});
