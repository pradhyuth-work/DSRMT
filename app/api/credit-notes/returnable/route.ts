import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { returnable } from "@/lib/credit-notes";

export const dynamic = "force-dynamic";

/** ?invoiceId= : the bill's lines and how many of each can still be returned. Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    return NextResponse.json(await returnable(new URL(req.url).searchParams.get("invoiceId") ?? ""));
  } catch (err) {
    return errorResponse(err);
  }
}
