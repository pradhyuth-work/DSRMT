import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { errorResponse, parseBody } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { processExternalBills } from "@/lib/external-bills";
import { istDay, monthRange } from "@/lib/tax-reports";
import type { ExternalBillDTO } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const text = (max: number) => z.string().max(max).default("");
const uploadSchema = z.object({
  rows: z.array(z.object({
    date: text(30), series: text(30), number: text(30), buyer: text(200), product: text(200),
    rate: z.coerce.number().finite(), qty: z.coerce.number().finite(),
  })).min(1, "The file has no rows").max(5000, "At most 5000 rows per upload"),
  defaultDate: z.string().max(30).optional(),
  aliases: z.record(z.string(), z.string()).optional(),
  dryRun: z.boolean(),
});

/**
 * Bills made elsewhere (another series, e.g. MLB) uploaded as CSV so they show in the GSTR reports. All are B2C.
 * Never touches stock, outlet balances or payments. POST checks (dryRun) or saves; GET lists a month. Admin only.
 */
export async function POST(req: Request) {
  try {
    const user = await authorize(req, ["admin"]);
    const input = await parseBody(req, uploadSchema);
    return NextResponse.json(await processExternalBills(input, user.id));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const month = new URL(req.url).searchParams.get("month") ?? "";
    // No month = every upload, so nothing uploaded in the past is ever out of sight.
    const rows = await prisma.externalBill.findMany({
      where: month ? { billDate: monthRange(month) } : {},
      include: { items: { include: { product: { select: { name: true } } }, orderBy: { id: "asc" } } },
      orderBy: [{ billDate: "desc" }, { createdAt: "desc" }],
    });
    const bills: ExternalBillDTO[] = rows.map((b) => ({
      id: b.id, invoiceNumber: b.invoiceNumber, date: istDay(b.billDate), buyer: b.buyer, lines: b.items.length, total: b.totalAmount,
      gross: Math.round(b.items.reduce((s, i) => s + i.rate * i.quantity, 0) * 100) / 100,
      taxable: Math.round(b.items.reduce((s, i) => s + i.taxable, 0) * 100) / 100,
      tax: Math.round(b.items.reduce((s, i) => s + i.taxAmt, 0) * 100) / 100,
      uploadedOn: istDay(b.createdAt), batchId: b.batchId,
      items: b.items.map((i) => ({ product: i.product.name, hsn: i.hsnCode ?? "", qty: i.quantity, rate: i.rate, mrp: i.mrp, gstRate: i.gstRate, taxable: i.taxable, tax: i.taxAmt, gross: i.gross })),
    }));
    return NextResponse.json({ bills });
  } catch (err) {
    return errorResponse(err);
  }
}
