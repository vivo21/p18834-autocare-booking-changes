import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { joinWaitlist, listWaitlist } from "@/lib/waitlist";

export async function GET(req: Request) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const startAt = new URL(req.url).searchParams.get("start_at");
    return ok(await listWaitlist(dealer, startAt));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const out = await joinWaitlist(dealer, await readBody(req));
    return ok(out.entry, out.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
