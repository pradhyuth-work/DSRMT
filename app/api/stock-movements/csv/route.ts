import { prisma } from "@/lib/prisma";
import { csvResponse, errorResponse, toCsv } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { stockMovementsQuerySchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

/** Inward history (stock received) as CSV, for the same ?from=&to= range as the list. No
 * range means all time, and there is deliberately no row cap. Admin and stock. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin", "stock"]);
    const { from, to } = stockMovementsQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
    const rows = await prisma.stockMovement.findMany({
      where: { type: "RECEIVE", createdAt: from || to ? { gte: from, lte: to } : undefined },
      orderBy: { createdAt: "desc" },
      include: { product: { select: { name: true } }, staff: { select: { name: true } } },
    });
    const csv = toCsv(
      ["Date", "Product", "Quantity", "Bill / Supplier Ref", "Details", "Received By"],
      rows.map((m) => [
        m.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
        m.product.name,
        m.change,
        m.supplierRef ?? "",
        m.reason ?? "",
        m.staff.name,
      ]),
    );
    return csvResponse(csv, "inward-history.csv");
  } catch (err) {
    return errorResponse(err);
  }
}
