import { prisma } from "@/lib/prisma";
import { csvResponse, errorResponse, toCsv } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { stockMovementsQuerySchema } from "@/lib/validation";
import { INWARD_HEADER, inwardRows } from "@/lib/inward-csv";

export const dynamic = "force-dynamic";

/** Full inward history as CSV, for the same ?from=&to= range as the list. No range means all
 * time, and there is deliberately no row cap. Supplier prices are in it, so admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const { from, to } = stockMovementsQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
    const [movements, purchases] = await Promise.all([
      prisma.stockMovement.findMany({
        where: { OR: [{ change: { gt: 0 } }, { reason: { startsWith: "Purchase entry" } }] },
        orderBy: { createdAt: "asc" },
        include: { product: { select: { name: true } }, staff: { select: { name: true } } },
      }),
      prisma.purchase.findMany({ include: { lines: true } }),
    ]);
    const rows = inwardRows(
      movements.map((m) => ({ ...m, productName: m.product.name, staffName: m.staff.name })),
      purchases.flatMap((p) => p.lines.map((l) => ({ ...l, ref: `${p.invoiceNo} · ${p.supplierName}`, billDate: p.invoiceDate }))),
      from,
      to,
    );
    return csvResponse(toCsv(INWARD_HEADER, rows), "inward-history.csv");
  } catch (err) {
    return errorResponse(err);
  }
}
