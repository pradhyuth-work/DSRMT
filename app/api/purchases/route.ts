import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { HttpError, errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { round2 } from "@/lib/money";
import { istDay } from "@/lib/tax-reports";
import { purchaseEntryNos } from "@/lib/purchase-entry";
import type { PurchaseDTO } from "@/lib/types";

export const dynamic = "force-dynamic";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Supplier bills entered, newest first. Admin only.
 * With ?from=YYYY-MM-DD&to=YYYY-MM-DD (either may be left out): every bill whose invoice date falls in
 * that range, for the Purchase register. With neither: just the latest 100, which the inwarding form prefills from.
 */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const params = new URL(req.url).searchParams;
    const from = params.get("from") || "";
    const to = params.get("to") || "";
    if ((from && !DAY.test(from)) || (to && !DAY.test(to))) throw new HttpError(400, "Dates must be YYYY-MM-DD");
    const ranged = Boolean(from || to);
    const rows = await prisma.purchase.findMany({
      where: ranged ? { invoiceDate: { gte: from ? new Date(`${from}T00:00:00+05:30`) : undefined, lte: to ? new Date(`${to}T23:59:59.999+05:30`) : undefined } } : undefined,
      orderBy: ranged ? [{ invoiceDate: "desc" }, { createdAt: "desc" }] : { createdAt: "desc" },
      take: ranged ? 2000 : 100,
      include: { lines: { include: { product: { select: { name: true } } } } },
    });
    const entries = await prisma.$transaction((tx) => purchaseEntryNos(tx), { timeout: 30_000 });
    const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
    const body: PurchaseDTO[] = rows.map((p) => ({
      id: p.id, entryNo: entries.get(p.id) ?? "", supplierName: p.supplierName, supplierGstin: p.supplierGstin, invoiceNo: p.invoiceNo, invoiceDate: istDay(p.invoiceDate),
      priceMode: p.priceMode as PurchaseDTO["priceMode"],
      taxable: sum(p.lines.map((l) => l.taxable)), tax: sum(p.lines.map((l) => l.taxAmt)), amount: sum(p.lines.map((l) => l.amount)),
      lines: p.lines.map((l) => ({
        id: l.id, productId: l.productId, productName: l.product.name, hsnCode: l.hsnCode, gstRate: l.gstRate, packs: l.packs, quantity: l.quantity,
        quantityUnit: l.quantityUnit as "M" | "PACK" | "PCS", price: l.price, priceUnit: l.priceUnit as "M" | "PACK" | "PCS",
        sticksPerPack: l.sticksPerPack, amount: l.amount, mrp: l.mrp, taxable: l.taxable, tax: l.taxAmt,
      })),
    }));
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
