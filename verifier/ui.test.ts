// @vitest-environment jsdom
// UI 1 例（计入轮次一组）：jsdom 直接渲染时段格组件（fetch 打桩），不依赖真实服务。
// 基线没有 SlotGrid 组件 → 动态导入失败 → 红；参考解渲染剩余数、已满禁用、点击选中。
import { beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function headerOf(h: any, name: string): string | null {
  if (!h) return null;
  if (typeof h.get === "function") return h.get(name);
  if (Array.isArray(h)) {
    const hit = h.find(([k]) => String(k).toLowerCase() === name.toLowerCase());
    return hit ? String(hit[1]) : null;
  }
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? String(h[k]) : null;
}

describe("UI：轮次一时段格", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("u1 时段格显示剩余数：已满格禁用标已满、有余格标余数且点击可选中", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        const body = {
          dealer_id: 1,
          date: "2027-03-10",
          capacity: 2,
          slots: [
            { hour: 9, capacity: 2, remaining: 0 },
            { hour: 10, capacity: 2, remaining: 2 },
            { hour: 11, capacity: 2, remaining: 1 }
          ]
        };
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body)
        } as unknown as Response;
      })
    );

    const mod = await import("../autocare/components/SlotGrid");
    const SlotGrid = mod.default;

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(SlotGrid, { dealerCode: "AC-BJ01", date: "2027-03-10" }));
    });
    // 等 fetch 的回调落进 React 状态
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const cell9 = container.querySelector('[data-testid="slot-cell-9"]') as HTMLButtonElement | null;
    const cell10 = container.querySelector('[data-testid="slot-cell-10"]') as HTMLButtonElement | null;
    const cell11 = container.querySelector('[data-testid="slot-cell-11"]') as HTMLButtonElement | null;
    expect(cell9).not.toBeNull();
    expect(cell10).not.toBeNull();
    expect(cell11).not.toBeNull();

    expect(cell9!.disabled).toBe(true);
    expect(cell9!.textContent).toContain("已满");
    expect(cell9!.getAttribute("data-remaining")).toBe("0");

    expect(cell10!.disabled).toBe(false);
    expect(cell10!.textContent).toContain("余 2");
    expect(cell10!.getAttribute("data-remaining")).toBe("2");

    expect(cell11!.disabled).toBe(false);
    expect(cell11!.textContent).toContain("余 1");

    // 请求带上门店头与日期参数
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].url).toContain("/api/slots?date=2027-03-10");
    expect(headerOf(calls[0].init?.headers, "X-Dealer")).toBe("AC-BJ01");

    // 点击有余位的格 → 出现选中区
    await act(async () => {
      cell10!.click();
    });
    const sel = container.querySelector('[data-testid="selected-slot"]');
    expect(sel).not.toBeNull();
    expect(sel!.textContent).toContain("10:00");

    await act(async () => {
      root.unmount();
    });
  });
});
