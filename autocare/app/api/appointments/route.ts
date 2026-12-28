import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { createAppointment, listAppointments } from "@/lib/booking";

export async function GET(req: Request) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    return ok(await listAppointments(dealer, new URL(req.url).searchParams));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const dealer = await dealerFrom(req);
    if (!dealer) return fail(401, "dealer_required");
    const body = await readBody(req);
    const idemKey = (req.headers.get("idempotency-key") || "").trim() || null;
    const out = await createAppointment(dealer, body, idemKey);
    return ok(out.appointment, out.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
