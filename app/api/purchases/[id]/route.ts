import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, TRANSACTION_TIMEOUT_MS, errorResponse, parseBody } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { purchaseUpdateSchema } from "@/lib/validation";
import { financialYear, purchaseLine } from "@/lib/purchase";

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

/**
 * Corrects a saved supplier bill: supplier, invoice number and date, price mode, and each line's quantity,
 * price, GST rate and MRP. Products and the set of lines stay as they were (to change those, delete the bill
 * and enter it again). Stock moves by the difference in packs on each line, logged as an adjustment; refused
 * when stock has already gone below what the corrected bill would leave. Admin only.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await authorize(req, ["admin"]);
    const { id } = await params;
    const input = await parseBody(req, purchaseUpdateSchema);
    const date = new Date(`${input.invoiceDate}T00:00:00+05:30`);
    if (Number.isNaN(date.getTime())) throw new HttpError(400, "Invoice date is not a real date");
    if (date.getTime() > Date.now()) throw new HttpError(400, "Invoice date is in the future");
    const fy = financialYear(input.invoiceDate);
    const supplierRef = `${input.invoiceNo} · ${input.supplierName}`;

    await prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({ where: { id }, include: { lines: { include: { product: { select: { name: true } } } } } });
      if (!purchase) throw new HttpError(404, "Purchase not found");
      if (input.lines.length !== purchase.lines.length || !purchase.lines.every((l) => input.lines.some((x) => x.id === l.id))) {
        throw new HttpError(400, "The bill's lines have changed; reload the register and try again");
      }
      const clash = await tx.purchase.findFirst({
        where: { supplierGstin: input.supplierGstin, invoiceNo: input.invoiceNo, financialYear: fy, NOT: { id } }, select: { id: true },
      });
      if (clash) throw new HttpError(409, `Bill ${input.invoiceNo} from this supplier is already inwarded`);

      const errors: { row: number; error: string }[] = [];
      const edits = purchase.lines.map((old, i) => {
        const x = input.lines.find((l) => l.id === old.id)!;
        const unit = x.unit;
        const mrp = input.priceMode === "INCLUSIVE" ? null : x.mrp ?? null;
        const f = purchaseLine({ mode: input.priceMode, quantity: x.quantity, unit, sticksPerPack: old.sticksPerPack, total: x.total, gstRate: x.gstRate, mrp });
        if (!f) {
          errors.push({ row: i + 1, error: input.priceMode === "MRP" && !mrp ? `${old.product.name}: enter the MRP per pack` : `${old.product.name}: the quantity doesn't come to a whole number of packs or pieces` });
        }
        return { old, x, mrp, f };
      });
      if (errors.length > 0) throw new HttpError(400, `${errors.length} problem${errors.length === 1 ? "" : "s"} in the lines`, { errors });

      // Same product on two lines: net the changes so the stock check sees the combined effect.
      const delta = new Map<string, number>();
      for (const e of edits) delta.set(e.old.productId, (delta.get(e.old.productId) ?? 0) + (e.f!.packs - e.old.packs));
      for (const [productId, d] of delta) {
        if (d === 0) continue;
        const done = await tx.product.updateMany({ where: { id: productId, ...(d < 0 ? { stockQty: { gte: -d } } : {}) }, data: { stockQty: { increment: d } } });
        if (done.count === 0) {
          const name = purchase.lines.find((l) => l.productId === productId)!.product.name;
          throw new HttpError(409, `Can't change: some of the ${name} from this bill has already left stock`);
        }
        await tx.stockMovement.create({
          data: { productId, change: d, type: "ADJUST", reason: "Purchase entry edited", supplierRef, staffId: user.id },
        });
      }

      await tx.purchase.update({
        where: { id },
        data: { supplierName: input.supplierName, supplierGstin: input.supplierGstin, invoiceNo: input.invoiceNo, invoiceDate: date, financialYear: fy, priceMode: input.priceMode },
      });
      for (const { old, x, mrp, f } of edits) {
        await tx.purchaseLine.update({
          where: { id: old.id },
          data: { gstRate: x.gstRate, quantity: x.quantity, quantityUnit: x.unit, packs: f!.packs, price: f!.rate, priceUnit: f!.rateUnit, mrp, taxable: f!.taxable, taxAmt: f!.tax, amount: f!.amount },
        });
      }
    }, { timeout: TRANSACTION_TIMEOUT_MS });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
