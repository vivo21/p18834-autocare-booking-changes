import { dealerFrom, errorResponse, fail, ok, readBody } from "@/lib/api";
import { createAppointment, listAppointments } from "@/lib/booking";
import { sendAppointmentSms } from "@/lib/notify";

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
    // 新单成功后触发通知桩（内存收集器，不外发）；幂等回放不重复通知
    if (out.created && out.appointment) {
      sendAppointmentSms(out.appointment, typeof body.phone === "string" ? body.phone.trim() : "");
    }
    return ok(out.appointment, out.created ? 201 : 200);
  } catch (e) {
    return errorResponse(e);
  }
}
