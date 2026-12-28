import { errorResponse, ok } from "@/lib/api";
import { query } from "@/lib/db";

export async function GET() {
  try {
    const rows = await query(
      "SELECT id, code, name, city, slot_capacity FROM dealers ORDER BY id"
    );
    return ok(rows);
  } catch (e) {
    return errorResponse(e);
  }
}
