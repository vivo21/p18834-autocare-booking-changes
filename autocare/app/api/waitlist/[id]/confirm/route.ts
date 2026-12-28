import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { confirmWaitlistEntry } from "@/lib/waitlist";

// 确认递补名额：占格生成生效预约，名额置 confirmed 并回填 appointment_id。
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const { id } = await ctx.params;
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) return fail(404, "waitlist_not_found");
    await readBody(req);
    return ok(await confirmWaitlistEntry(dealer, numeric), 201);
  } catch (e) {
    return errorResponse(e);
  }
}
