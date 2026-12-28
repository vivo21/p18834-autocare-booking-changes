import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { noShowAppointment } from "@/lib/booking";

// 爽约标记（轮次三）：仅已开始的 confirmed 可标，扣 20 信用分且幂等。
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const { id } = await ctx.params;
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) return fail(404, "appointment_not_found");
    await readBody(req);
    return ok(await noShowAppointment(dealer, numeric));
  } catch (e) {
    return errorResponse(e);
  }
}
