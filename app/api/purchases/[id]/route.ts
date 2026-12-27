import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, TRANSACTION_TIMEOUT_MS, errorResponse, parseBody } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { purchaseUpdateSchema } from "@/lib/validation";
import { financialYear, purchaseLine } from "@/lib/purchase";
import { createPurchasedProduct } from "@/lib/gpi-codes";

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
 * Corrects a saved supplier bill: supplier, invoice number and date, price mode, and the lines.
 * Lines can be changed (including the product), added or removed, and a line can bring a product that is not in the list yet. Stock moves by the difference in packs for
 * each product, logged as an adjustment; refused when stock has already gone below what the corrected bill
 * would leave. Admin only.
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
      // Writing first locks the bill, so a second save waits and then sees the new lines.
      await tx.purchase.updateMany({ where: { id }, data: { priceMode: input.priceMode } });
      const purchase = await tx.purchase.findUnique({ where: { id }, include: { lines: true } });
      if (!purchase) throw new HttpError(404, "Purchase not found");
      const oldById = new Map(purchase.lines.map((l) => [l.id, l]));
      const kept = input.lines.flatMap((l) => (l.id ? [l.id] : []));
      if (
        input.knownLineIds.length !== oldById.size || !input.knownLineIds.every((x) => oldById.has(x)) ||
        new Set(kept).size !== kept.length || !kept.every((x) => oldById.has(x))
      ) {
        throw new HttpError(400, "The bill's lines have changed; reload the register and try again");
      }
      const clash = await tx.purchase.findFirst({
        where: { supplierGstin: input.supplierGstin, invoiceNo: input.invoiceNo, financialYear: fy, NOT: { id } }, select: { id: true },
      });
      if (clash) throw new HttpError(409, `Bill ${input.invoiceNo} from this supplier is already inwarded`);

      const lines: (Omit<(typeof input.lines)[number], "productId"> & { productId: string })[] = [];
      for (const l of input.lines) {
        const productId = l.newProduct
          ? (await createPurchasedProduct(tx, { ...l.newProduct, gstRate: l.gstRate, sticksPerPack: l.unit === "PCS" ? undefined : l.sticksPerPack })).id
          : l.productId!;
        lines.push({ ...l, productId });
      }

      const ids = [...new Set([...lines.map((l) => l.productId), ...purchase.lines.map((l) => l.productId)])];
      const products = new Map(
        (await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, hsnCode: true, sticksPerPack: true } })).map((p) => [p.id, p]),
      );

      const errors: { row: number; error: string }[] = [];
      const edits = lines.flatMap((x, i) => {
        const row = i + 1;
        const product = products.get(x.productId);
        if (!product) {
          errors.push({ row, error: `Line ${row}: that product no longer exists` });
          return [];
        }
        const old = x.id ? oldById.get(x.id)! : null;
        // An unchanged product keeps the pack size and HSN this bill was entered with.
        const same = old?.productId === x.productId ? old : null;
        const sticksPerPack = same?.sticksPerPack ?? (x.unit === "PCS" ? 1 : x.sticksPerPack ?? product.sticksPerPack ?? 0);
        const hsnCode = same?.hsnCode ?? product.hsnCode ?? "";
        const mrp = input.priceMode === "INCLUSIVE" ? null : x.mrp ?? null;
        const f = purchaseLine({ mode: input.priceMode, quantity: x.quantity, unit: x.unit, sticksPerPack, total: x.total, gstRate: x.gstRate, mrp });
        if (!hsnCode) errors.push({ row, error: `${product.name}: set its HSN code in Inventory first` });
        if (!f) {
          errors.push({ row, error: input.priceMode === "MRP" && !mrp ? `${product.name}: enter the MRP per pack` : `${product.name}: the quantity doesn't come to a whole number of packs or pieces` });
          return [];
        }
        const data = {
          productId: x.productId, hsnCode, sticksPerPack, gstRate: x.gstRate, quantity: x.quantity, quantityUnit: x.unit,
          packs: f.packs, price: f.rate, priceUnit: f.rateUnit, mrp, taxable: f.taxable, taxAmt: f.tax, amount: f.amount,
        };
        return [{ id: old?.id, data }];
      });
      if (errors.length > 0) throw new HttpError(400, `${errors.length} problem${errors.length === 1 ? "" : "s"} in the lines`, { errors });

      // Netted per product, so moving a quantity between lines doesn't trip the stock check.
      const delta = new Map<string, number>();
      for (const e of edits) delta.set(e.data.productId, (delta.get(e.data.productId) ?? 0) + e.data.packs);
      for (const l of purchase.lines) delta.set(l.productId, (delta.get(l.productId) ?? 0) - l.packs);
      for (const [productId, d] of delta) {
        if (d === 0) continue;
        const done = await tx.product.updateMany({ where: { id: productId, ...(d < 0 ? { stockQty: { gte: -d } } : {}) }, data: { stockQty: { increment: d } } });
        if (done.count === 0) throw new HttpError(409, `Can't change: some of the ${products.get(productId)?.name} from this bill has already left stock`);
        await tx.stockMovement.create({
          data: { productId, change: d, type: "ADJUST", reason: "Purchase entry edited", supplierRef, staffId: user.id },
        });
      }

      // A renumbered bill (or renamed supplier) takes its stock entries along; the inward history matches
      // them to the bill by this reference, and would otherwise show the old number with no amount.
      const oldRef = `${purchase.invoiceNo} · ${purchase.supplierName}`;
      if (oldRef !== supplierRef) {
        // The same number can come round again in a later year: stop at that bill's entries.
        const later = await tx.purchase.findFirst({
          where: { invoiceNo: purchase.invoiceNo, supplierName: purchase.supplierName, createdAt: { gt: purchase.createdAt } },
          orderBy: { createdAt: "asc" }, select: { createdAt: true },
        });
        // Stock entries are written just before the bill itself, in the same save.
        const sameSave = 2 * 60_000;
        await tx.stockMovement.updateMany({
          where: {
            supplierRef: oldRef, productId: { in: ids },
            createdAt: { gte: new Date(purchase.createdAt.getTime() - sameSave), ...(later ? { lt: new Date(later.createdAt.getTime() - sameSave) } : {}) },
          },
          data: { supplierRef },
        });
      }

      await tx.purchase.update({
        where: { id },
        data: { supplierName: input.supplierName, supplierGstin: input.supplierGstin, invoiceNo: input.invoiceNo, invoiceDate: date, financialYear: fy, priceMode: input.priceMode },
      });
      await tx.purchaseLine.deleteMany({ where: { purchaseId: id, id: { notIn: kept } } });
      for (const e of edits) {
        if (e.id) await tx.purchaseLine.update({ where: { id: e.id }, data: e.data });
        else await tx.purchaseLine.create({ data: { ...e.data, purchaseId: id } });
        // Remember a pack size typed here for a product that had none.
        if (e.data.quantityUnit !== "PCS" && !products.get(e.data.productId)!.sticksPerPack) {
          await tx.product.update({ where: { id: e.data.productId }, data: { sticksPerPack: e.data.sticksPerPack } });
        }
      }
    }, { timeout: TRANSACTION_TIMEOUT_MS });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
