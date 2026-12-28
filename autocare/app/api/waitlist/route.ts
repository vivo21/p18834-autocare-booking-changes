import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { joinWaitlist, listWaitlist } from "@/lib/waitlist";

// 候补队列：GET 按 start_at 列本格队列（seq 升序）；POST 入队（已存在 waiting 回原记录 200，新建 201）。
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
    const body = await readBody(req);
    const out = await joinWaitlist(dealer, body);
    return ok(out.entry, out.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
