import { prisma } from "@/lib/prisma";
import { errorResponse, csvResponse, toCsv } from "@/lib/api";
import { authorize } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Blank upload template: the seven columns in A to G, and every product name exactly as DSRMT has it
 * down column L, to copy from so names always match. Column L is not read on upload. Admin only.
 */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const products = await prisma.product.findMany({ select: { name: true }, orderBy: { productCode: "asc" } });
    const header = ["BillDate", "Series", "NUMBER", "Buyer", "Product", "Rate", "Qty", "", "", "", "", "Product names (copy from here)"];
    const rows = products.map((p) => ["", "", "", "", "", "", "", "", "", "", "", p.name]);
    return csvResponse(toCsv(header, rows), "upload-bills-template.csv");
  } catch (err) {
    return errorResponse(err);
  }
}
