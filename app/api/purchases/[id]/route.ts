import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, TRANSACTION_TIMEOUT_MS, errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";

/**
 * Removes a wrongly entered supplier bill: its packs come back out of stock (logged as an adjustment)
 * and it leaves the purchase reports. Refused when some of that stock has already gone. Admin only.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await authorize(req, ["admin"]);
    const { id } = await params;
    await prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({ where: { id }, include: { lines: { include: { product: { select: { name: true } } } } } });
      if (!purchase) throw new HttpError(404, "Purchase not found");
      // Deleting first locks the row, so a double tap can't take the stock out twice.
      await tx.purchase.delete({ where: { id } });
      for (const l of purchase.lines) {
        const done = await tx.product.updateMany({ where: { id: l.productId, stockQty: { gte: l.packs } }, data: { stockQty: { decrement: l.packs } } });
        if (done.count === 0) throw new HttpError(409, `Can't delete: some of the ${l.product.name} from this bill has already left stock`);
        await tx.stockMovement.create({
          data: { productId: l.productId, change: -l.packs, type: "ADJUST", reason: "Purchase entry deleted", supplierRef: `${purchase.invoiceNo} · ${purchase.supplierName}`, staffId: user.id },
        });
      }
    }, { timeout: TRANSACTION_TIMEOUT_MS });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
