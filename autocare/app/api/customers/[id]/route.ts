import { errorResponse, fail, ok } from "@/lib/api";
import { query } from "@/lib/db";
import type { CustomerRow } from "@/lib/booking";

// GET /api/customers/:id
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const numeric = Number(id);
    if (!Number.isInteger(numeric) || numeric <= 0) return fail(404, "customer_not_found");
    const rows = await query<CustomerRow>("SELECT * FROM customers WHERE id = $1", [numeric]);
    if (!rows[0]) return fail(404, "customer_not_found");
    const c = rows[0];
    return ok({
      id: c.id,
      phone: c.phone,
      name: c.name,
      plate: c.plate,
      member_level: c.member_level,
      credit_score: c.credit_score
    });
  } catch (e) {
    return errorResponse(e);
  }
}
