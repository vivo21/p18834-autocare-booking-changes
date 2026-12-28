import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { rescheduleAppointment } from "@/lib/booking";

// 改期（轮次一+二）：PATCH { start_at }，返回新预约形态 + fee_cents。
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const { id } = await ctx.params;
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) return fail(404, "appointment_not_found");
    const body = await readBody(req);
    return ok(await rescheduleAppointment(dealer, numeric, body));
  } catch (e) {
    return errorResponse(e);
  }
}
