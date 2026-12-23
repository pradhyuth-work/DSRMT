import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { outletReturnable, returnable } from "@/lib/credit-notes";

export const dynamic = "force-dynamic";

/** ?invoiceId= : the bill's lines, or ?outletId= : the outlet's products over all its bills, and how many of each can still be returned. Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const params = new URL(req.url).searchParams;
    const outletId = params.get("outletId");
    return NextResponse.json(outletId ? await outletReturnable(outletId) : await returnable(params.get("invoiceId") ?? ""));
  } catch (err) {
    return errorResponse(err);
  }
}
