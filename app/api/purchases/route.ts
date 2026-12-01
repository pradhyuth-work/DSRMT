import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { round2 } from "@/lib/money";
import { istDay } from "@/lib/tax-reports";
import type { PurchaseDTO } from "@/lib/types";

export const dynamic = "force-dynamic";

/** The latest supplier bills entered, newest first. Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const rows = await prisma.purchase.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { lines: { include: { product: { select: { name: true } } } } },
    });
    const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
    const body: PurchaseDTO[] = rows.map((p) => ({
      id: p.id, supplierName: p.supplierName, supplierGstin: p.supplierGstin, invoiceNo: p.invoiceNo, invoiceDate: istDay(p.invoiceDate),
      priceMode: p.priceMode as PurchaseDTO["priceMode"],
      taxable: sum(p.lines.map((l) => l.taxable)), tax: sum(p.lines.map((l) => l.taxAmt)), amount: sum(p.lines.map((l) => l.amount)),
      lines: p.lines.map((l) => ({ id: l.id, productName: l.product.name, packs: l.packs, quantity: l.quantity, quantityUnit: l.quantityUnit as "M" | "PACK" | "PCS", price: l.price, priceUnit: l.priceUnit as "M" | "PACK" | "PCS", sticksPerPack: l.sticksPerPack, amount: l.amount, mrp: l.mrp })),
    }));
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
