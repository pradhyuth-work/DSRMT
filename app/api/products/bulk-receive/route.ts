import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, errorResponse, parseBody } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { bulkReceiveSchema } from "@/lib/validation";
import { round2 } from "@/lib/money";
import { reserveProductCode } from "@/lib/product-codes";
import { financialYear, purchaseLine } from "@/lib/purchase";
import { purchaseEntryNos } from "@/lib/purchase-entry";
import type { BulkReceiveResponse, BulkReceiveResultRow } from "@/lib/types";

const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * Inwarding one supplier bill (typed, CSV or scanned: all post the same shape here). Admin only.
 *
 * Saves the bill with its prices and tax (for the purchase GST reports) and adds the packs (or pieces) to stock.
 * Each row tops up the product of that name (case-insensitive) or creates it. All rows are checked
 * first; if any has a problem, nothing is written.
 */
export async function POST(req: Request) {
  try {
    const user = await authorize(req, ["admin"]);
    const input = await parseBody(req, bulkReceiveSchema);
    const { rows, supplierName, supplierGstin, invoiceNo, invoiceDate, priceMode } = input;

    const date = new Date(`${invoiceDate}T00:00:00+05:30`);
    if (Number.isNaN(date.getTime())) throw new HttpError(400, "Invoice date is not a real date");
    if (date.getTime() > Date.now()) throw new HttpError(400, "Invoice date is in the future");
    const fy = financialYear(invoiceDate);
    const supplierRef = `${invoiceNo} · ${supplierName}`;

    const { out: results, entryNo } = await prisma.$transaction(async (tx) => {
      const dup = await tx.purchase.findUnique({
        where: { supplierGstin_invoiceNo_financialYear: { supplierGstin, invoiceNo, financialYear: fy } },
        select: { id: true },
      });
      if (dup) throw new HttpError(409, `Bill ${invoiceNo} from this supplier is already inwarded`);

      const existingByName = new Map(
        (await tx.product.findMany({ select: { id: true, name: true } })).map((p) => [nameKey(p.name), p]),
      );

      const errors: { row: number; error: string }[] = [];
      const newNames = new Map<string, number>();
      const figures: NonNullable<ReturnType<typeof purchaseLine>>[] = [];
      rows.forEach((r, i) => {
        const row = i + 1;
        const f = purchaseLine({ mode: priceMode, quantity: r.quantity, unit: r.unit, sticksPerPack: r.sticksPerPack, total: r.total, gstRate: r.gstRate, mrp: r.mrp ?? null });
        if (!f) {
          errors.push({ row, error: priceMode === "MRP" && !r.mrp ? "Enter the MRP per pack" : "The quantity doesn't come to a whole number of packs or pieces" });
        } else figures[i] = f;
        if (existingByName.has(nameKey(r.name))) return;
        if (r.unitPrice === undefined) {
          errors.push({ row, error: `"${r.name}" isn't an existing product — give a selling price to create it, or check the spelling` });
        }
        const earlier = newNames.get(nameKey(r.name));
        if (earlier) errors.push({ row, error: `"${r.name}" is already used earlier in this bill (row ${earlier})` });
        else newNames.set(nameKey(r.name), row);
      });
      if (errors.length > 0) {
        throw new HttpError(400, `${errors.length} problem${errors.length === 1 ? "" : "s"} in the rows`, { errors });
      }

      const out: BulkReceiveResultRow[] = [];
      const lines = [];
      for (const [i, r] of rows.entries()) {
        const f = figures[i];
        const existing = existingByName.get(nameKey(r.name));
        // Piece items have no pack size to remember.
        const sticks = r.unit === "PCS" ? undefined : r.sticksPerPack;
        const product = existing
          ? await tx.product.update({ where: { id: existing.id }, data: { stockQty: { increment: f.packs }, sticksPerPack: sticks } })
          : await tx.product.create({
              data: {
                productCode: await reserveProductCode(tx, undefined), name: r.name, unitPrice: round2(r.unitPrice!), stockQty: f.packs,
                sticksPerPack: sticks, hsnCode: r.hsnCode, gstRate: r.gstRate, mrp: r.mrp ?? null,
                uqc: r.unit === "PCS" ? "PCS" : undefined,
              },
            });
        await tx.stockMovement.create({
          data: { productId: product.id, change: f.packs, type: "RECEIVE", reason: existing ? "Purchase" : "Purchase — new product", supplierRef, staffId: user.id },
        });
        lines.push({
          productId: product.id, hsnCode: r.hsnCode, gstRate: r.gstRate, quantity: r.quantity, quantityUnit: r.unit,
          sticksPerPack: r.sticksPerPack, packs: f.packs, price: f.rate, priceUnit: f.rateUnit, mrp: priceMode === "INCLUSIVE" ? null : r.mrp ?? null,
          taxable: f.taxable, taxAmt: f.tax, amount: f.amount,
        });
        out.push({ row: i + 1, action: existing ? "RESTOCK" : "CREATE", productId: product.id, productCode: product.productCode, productName: product.name, newStockQty: product.stockQty });
      }

      const purchase = await tx.purchase.create({
        data: { supplierName, supplierGstin, invoiceNo, invoiceDate: date, financialYear: fy, priceMode, createdById: user.id, lines: { create: lines } },
      });
      // Builds the supplier master from actual usage — update() here (not upsert, which
      // would always write) keeps a no-op write off the common "picked an existing
      // supplier unchanged" path; a brand-new GSTIN falls through to create().
      const updated = await tx.supplier.updateMany({ where: { gstin: supplierGstin }, data: { name: supplierName } });
      if (updated.count === 0) await tx.supplier.create({ data: { name: supplierName, gstin: supplierGstin } });
      return { out, entryNo: (await purchaseEntryNos(tx)).get(purchase.id)! };
    }, { timeout: 60_000, maxWait: 10_000 });

    const body: BulkReceiveResponse = { results, entryNo };
    return NextResponse.json(body, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
