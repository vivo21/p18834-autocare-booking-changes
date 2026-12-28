import { dealerFrom, errorResponse, fail, ok } from "@/lib/api";
import { getAppointment } from "@/lib/booking";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const { id } = await ctx.params;
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) return fail(404, "appointment_not_found");
    return ok(await getAppointment(dealer, numeric));
  } catch (e) {
    return errorResponse(e);
  }
}
