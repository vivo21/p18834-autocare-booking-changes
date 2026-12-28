import { errorResponse, ok, readBody } from "@/lib/api";
import { sweepWaitlist } from "@/lib/waitlist";

export async function POST(req: Request) {
  try {
    await readBody(req);
    return ok(await sweepWaitlist());
  } catch (e) {
    return errorResponse(e);
  }
}
