import { ApiError, errorResponse, fail, ok, readBody } from "@/lib/api";
import { query } from "@/lib/db";
import type { CustomerRow } from "@/lib/booking";

const LEVELS = ["regular", "silver", "gold", "platinum"];

function presentCustomer(c: CustomerRow) {
  return {
    id: c.id,
    phone: c.phone,
    name: c.name,
    plate: c.plate,
    member_level: c.member_level,
    credit_score: c.credit_score
  };
}

// POST /api/customers：按手机号建档（已存在则原样返回，200）。
export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const plate = typeof body.plate === "string" ? body.plate.trim() : "";
    const level = typeof body.member_level === "string" ? body.member_level : "regular";
    if (!phone || !name || !plate) throw new ApiError(400, "phone_name_plate_required");
    if (!LEVELS.includes(level)) throw new ApiError(422, "invalid_member_level");

    const existing = await query<CustomerRow>("SELECT * FROM customers WHERE phone = $1", [phone]);
    if (existing[0]) return ok(presentCustomer(existing[0]));

    const rows = await query<CustomerRow>(
      `INSERT INTO customers (phone, name, plate, member_level, credit_score)
       VALUES ($1,$2,$3,$4,100) RETURNING *`,
      [phone, name, plate, level]
    );
    return ok(presentCustomer(rows[0]), 201);
  } catch (e) {
    return errorResponse(e);
  }
}

// GET /api/customers?phone=...
export async function GET(req: Request) {
  try {
    const phone = (new URL(req.url).searchParams.get("phone") || "").trim();
    if (!phone) return fail(400, "phone_required");
    const rows = await query<CustomerRow>("SELECT * FROM customers WHERE phone = $1", [phone]);
    if (!rows[0]) return fail(404, "customer_not_found");
    return ok(presentCustomer(rows[0]));
  } catch (e) {
    return errorResponse(e);
  }
}
