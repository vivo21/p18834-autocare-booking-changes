// 时段格口径（全系统统一按 UTC）：一个时段格 = (门店, UTC 日期, UTC 小时)。
// 门店营业小时见 dealer_slot_hours（快保站 24 小时，其余门店 09:00–18:00）。
import { query } from "./db";

export const HOUR_MS = 3600000;

export type Cell = { date: string; hour: number };

// 只接受整点时间戳（UTC 分/秒/毫秒为 0），否则视为非法输入。
export function parseStartAt(raw: unknown): Date | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0) {
    return null;
  }
  return d;
}

export function slotCells(start: Date, durationHours: number): Cell[] {
  const out: Cell[] = [];
  for (let i = 0; i < durationHours; i++) {
    const t = new Date(start.getTime() + i * HOUR_MS);
    out.push({ date: t.toISOString().slice(0, 10), hour: t.getUTCHours() });
  }
  return out;
}

export async function dealerHours(dealerId: number): Promise<Set<number>> {
  const rows = await query<{ slot_hour: number }>(
    "SELECT slot_hour FROM dealer_slot_hours WHERE dealer_id = $1",
    [dealerId]
  );
  return new Set(rows.map((r) => Number(r.slot_hour)));
}

export function cellsAllowed(cells: Cell[], hours: Set<number>): boolean {
  return cells.every((c) => hours.has(c.hour));
}
