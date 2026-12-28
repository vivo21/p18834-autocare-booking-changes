import { errorResponse, ok, readBody } from "@/lib/api";
import { sweepWaitlist } from "@/lib/waitlist";

// 过期名额巡检（轮次三）：把已过确认窗的 offered 置为 expired，并同格顺延叫下一位。
export async function POST(req: Request) {
  try {
    await readBody(req);
    return ok(await sweepWaitlist());
  } catch (e) {
    return errorResponse(e);
  }
}
