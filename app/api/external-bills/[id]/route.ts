import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Removes one uploaded bill (e.g. a wrong upload) so it can be uploaded again. Admin only. */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { id } = await ctx.params;
    const found = await prisma.externalBill.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new HttpError(404, "Bill not found");
    await prisma.externalBill.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
