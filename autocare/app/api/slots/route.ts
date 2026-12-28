// 时段余量（轮次一）：按门店营业小时列出一个 UTC 日期内每格的容量与剩余量。
// 只读查询，不写 slot_usage；无计数行的格按 0 占位计（余量 = 门店容量）。
import { dealerFrom, errorResponse, fail, ok } from "@/lib/api";
import { query } from "@/lib/db";

export async function GET(req: Request) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const date = new URL(req.url).searchParams.get("date") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(422, "invalid_date");

    const hours = await query<{ slot_hour: number }>(
      "SELECT slot_hour FROM dealer_slot_hours WHERE dealer_id = $1 ORDER BY slot_hour",
      [dealer.id]
    );
    const used = await query<{ slot_hour: number; occupied: number }>(
      "SELECT slot_hour, occupied FROM slot_usage WHERE dealer_id = $1 AND slot_date = $2",
      [dealer.id, date]
    );
    const usedMap = new Map<number, number>();
    for (const u of used) usedMap.set(Number(u.slot_hour), Number(u.occupied));

    const capacity = dealer.slot_capacity;
    const slots = hours.map((h) => {
      const hour = Number(h.slot_hour);
      const occupied = usedMap.get(hour) ?? 0;
      return { hour, capacity, remaining: Math.max(0, capacity - occupied) };
    });
    return ok({ dealer_id: dealer.id, date, capacity, slots });
  } catch (e) {
    return errorResponse(e);
  }
}
