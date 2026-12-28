import { NextResponse } from "next/server";
import { errorResponse, fail } from "@/lib/api";
import { monthlyReconcileCsv } from "@/lib/reconcile";

export async function GET(req: Request) {
  try {
    const month = new URL(req.url).searchParams.get("month") || "";
    if (!/^\d{4}-\d{2}$/.test(month)) return fail(422, "invalid_month");
    const csv = await monthlyReconcileCsv(month);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="autocare-reconcile-${month}.csv"`
      }
    });
  } catch (e) {
    return errorResponse(e);
  }
}
