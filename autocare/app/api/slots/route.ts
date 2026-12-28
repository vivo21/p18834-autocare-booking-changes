// 时段余量（第二实现）：不读 slot_usage，直接按当日 confirmed 预约的起止与每格求交集计数。
import { dealerFrom, errorResponse, fail, ok } from "@/lib/api";
import { query } from "@/lib/db";
import { HOUR_MS } from "@/lib/slots";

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
    const dayStart = Date.parse(`${date}T00:00:00.000Z`);
    const dayEnd = dayStart + 24 * HOUR_MS;
    const booked = await query<{ start_at: Date | string; end_at: Date | string }>(
      `SELECT start_at, end_at FROM appointments
       WHERE dealer_id = $1 AND status = 'confirmed'
         AND start_at < $3::timestamptz AND end_at > $2::timestamptz`,
      [dealer.id, new Date(dayStart).toISOString(), new Date(dayEnd).toISOString()]
    );
    const spans = booked.map((b) => ({
      from: new Date(b.start_at).getTime(),
      to: new Date(b.end_at).getTime()
    }));

    const capacity = dealer.slot_capacity;
    const slots = hours.map((h) => {
      const hour = Number(h.slot_hour);
      const cellFrom = dayStart + hour * HOUR_MS;
      const cellTo = cellFrom + HOUR_MS;
      const used = spans.filter((s) => s.from < cellTo && s.to > cellFrom).length;
      return { hour, capacity, remaining: Math.max(0, capacity - used) };
    });
    return ok({ dealer_id: dealer.id, date, capacity, slots });
  } catch (e) {
    return errorResponse(e);
  }
}
