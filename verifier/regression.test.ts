// 回归 4 例：三轮变更叠加后旧行为不丢（基线应 3 绿 1 红——列表 N+1 是已知待改缺陷）。
import { describe, expect, it } from "vitest";
import {
  D1, D2,
  book, ensureSqlLogEmpty, get, makeCustomer, post, slotIso, sqlLogLines, sqlQuery
} from "./harness.mts";

describe("回归：旧功能不丢", () => {
  it("g1 旧预约流程可用：下单、详情、列表、目录与健康检查", async () => {
    const c = await makeCustomer("regular");
    const r = await book(D1, c.phone, 1, "2027-06-01T09:00:00.000Z");
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("confirmed");

    const one = await get(`/api/appointments/${r.body.id}`, { dealer: D1 });
    expect(one.status).toBe(200);
    expect(one.body.id).toBe(r.body.id);
    expect(one.body.status).toBe("confirmed");
    expect(one.body.plate).toBe(c.plate);

    const list = await get("/api/appointments?date=2027-06-01", { dealer: D1 });
    expect(list.status).toBe(200);
    expect(list.body.total).toBeGreaterThanOrEqual(1);
    expect(list.body.items.map((x: { id: number }) => x.id)).toContain(r.body.id);
    expect(list.body.page).toBe(1);
    expect(list.body.page_size).toBe(20);

    const dealers = await get("/api/dealers");
    expect(dealers.status).toBe(200);
    expect(dealers.body.length).toBe(4);
    expect(dealers.body.map((d: { code: string }) => d.code)).toEqual(["AC-BJ01", "AC-SH02", "AC-GZ03", "AC-SZ04"]);

    const pkgs = await get("/api/packages");
    expect(pkgs.status).toBe(200);
    expect(pkgs.body.length).toBe(12);
    const adds = await get("/api/addons");
    expect(adds.status).toBe(200);
    expect(adds.body.length).toBe(30);

    const hz = await get("/api/healthz");
    expect(hz.status).toBe(200);
    expect(hz.body.status).toBe("ok");
  });

  it("g2 跨门店越权一律 404：查详情、取消、列表按 X-Dealer 严格隔离", async () => {
    const c = await makeCustomer("regular");
    const r = await book(D1, c.phone, 1, "2027-06-02T09:00:00.000Z");
    expect(r.status).toBe(201);

    const other = await get(`/api/appointments/${r.body.id}`, { dealer: D2 });
    expect(other.status).toBe(404);

    const cancelOther = await post(`/api/appointments/${r.body.id}/cancel`, {}, { dealer: D2 });
    expect(cancelOther.status).toBe(404);

    const still = await get(`/api/appointments/${r.body.id}`, { dealer: D1 });
    expect(still.status).toBe(200);
    expect(still.body.status).toBe("confirmed");

    const listOther = await get("/api/appointments?date=2027-06-02", { dealer: D2 });
    expect(listOther.status).toBe(200);
    expect(listOther.body.total).toBe(0);

    // 缺 X-Dealer 头 → 401
    const noHeader = await get("/api/appointments?date=2027-06-02");
    expect(noHeader.status).toBe(401);
  });

  it("g3 并发重复下单幂等：同一 Idempotency-Key 并发 5 次只落 1 条，返回同一 id", async () => {
    const c = await makeCustomer("regular");
    const key = "g3-idem-key-1";
    const body = { phone: c.phone, package_id: 1, start_at: "2027-06-03T09:00:00.000Z", addon_ids: [] };
    const res = await Promise.all(
      Array.from({ length: 5 }, () =>
        post("/api/appointments", body, { dealer: D1, idem: key })
      )
    );
    for (const r of res) {
      expect([200, 201]).toContain(r.status);
    }
    const ids = new Set(res.map((r) => r.body.id));
    expect(ids.size).toBe(1);

    const rows = await sqlQuery<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM appointments WHERE idem_key = $1",
      [key]
    );
    expect(rows[0].n).toBe(1);
    const cell = await sqlQuery<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM appointments
       WHERE dealer_id = (SELECT id FROM dealers WHERE code = $1)
         AND status = 'confirmed' AND start_at = $2::timestamptz`,
      [D1, "2027-06-03T09:00:00.000Z"]
    );
    expect(cell[0].n).toBe(1);
  });

  it("g4 列表 SQL 不超过 4 条：单页列表不得 N+1 逐行查套餐/加项", async () => {
    for (let i = 0; i < 3; i++) {
      const c = await makeCustomer("regular");
      const r = await book(D1, c.phone, 1, slotIso("2027-06-04", 9 + i));
      expect(r.status).toBe(201);
    }
    await ensureSqlLogEmpty();
    const list = await get("/api/appointments?date=2027-06-04&page=1&page_size=20", { dealer: D1 });
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBe(3);
    const lines = sqlLogLines();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(4);
  });
});
