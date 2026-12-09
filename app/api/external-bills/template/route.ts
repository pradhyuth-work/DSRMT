import { prisma } from "@/lib/prisma";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { STYLE, buildXlsx, newSheet, setCell } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ROWS = 2000;

/**
 * Blank Excel template for Upload bills: the seven columns in A to G, every product name exactly as DSRMT
 * has it down column L, and a dropdown on Product (E) fed from that list so a name can't be mistyped.
 * BillDate is date-formatted dd-mm-yyyy so Save as CSV keeps dates unambiguous. Column L is ignored on
 * upload. Admin only.
 */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const products = await prisma.product.findMany({ select: { name: true }, orderBy: { productCode: "asc" } });
    const sh = newSheet("Bills");
    ["BillDate", "Series", "NUMBER", "Buyer", "Product", "Rate", "Qty"].forEach((h, i) => setCell(sh, i + 1, 1, { v: h, s: STYLE.HEADER }));
    setCell(sh, 12, 1, { v: "Product names (copy from here)", s: STYLE.HEADER });
    setCell(sh, 14, 1, { v: "When done: File > Save As > CSV (Comma delimited), then upload that file.", s: STYLE.BOLD_TEXT });
    for (let r = 2; r <= ROWS + 1; r++) setCell(sh, 1, r, { s: STYLE.DATE });
    products.forEach((p, i) => setCell(sh, 12, i + 2, { v: p.name, s: STYLE.TEXT }));
    [12, 10, 10, 32, 30, 10, 10, 3, 3, 3, 3, 34, 3, 60].forEach((w, i) => sh.colWidths.set(i + 1, w));
    sh.freeze = "A2";
    if (products.length > 0) sh.validations = [{ sqref: `E2:E${ROWS + 1}`, formula: `$L$2:$L$${products.length + 1}` }];
    const bytes = buildXlsx([sh]);
    return new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
      headers: { "Content-Type": XLSX_TYPE, "Content-Disposition": 'attachment; filename="upload-bills-template.xlsx"' },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
