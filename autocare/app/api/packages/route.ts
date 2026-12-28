import { errorResponse, ok } from "@/lib/api";
import { query } from "@/lib/db";

export async function GET() {
  try {
    const rows = await query(
      "SELECT id, code, name, duration_hours, labor_rate_cents, base_parts_cents FROM service_packages ORDER BY id"
    );
    return ok(rows);
  } catch (e) {
    return errorResponse(e);
  }
}
