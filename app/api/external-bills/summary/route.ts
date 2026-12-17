import { prisma } from "@/lib/prisma";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { round2 } from "@/lib/money";
import { monthRange } from "@/lib/tax-reports";
import { STYLE, buildXlsx, newSheet, setCell } from "@/lib/xlsx";

export const dynamic = "force-dynamic";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Product-wise sales summary of uploaded bills for ?month=YYYY-MM (no month = every upload). Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const month = new URL(req.url).searchParams.get("month") ?? "";
    const items = await prisma.externalBillItem.findMany({
      where: month ? { bill: { billDate: monthRange(month) } } : {},
      select: { billId: true, quantity: true, taxable: true, taxAmt: true, gross: true, hsnCode: true, gstRate: true, product: { select: { name: true, productCode: true } } },
    });
    const map = new Map<string, { code: number; name: string; hsn: string; rate: number; qty: number; bills: Set<string>; taxable: number; tax: number; gross: number }>();
    for (const i of items) {
      const k = `${i.product.name}|${i.gstRate}`;
      const e = map.get(k) ?? { code: i.product.productCode, name: i.product.name, hsn: i.hsnCode ?? "", rate: i.gstRate, qty: 0, bills: new Set<string>(), taxable: 0, tax: 0, gross: 0 };
      e.qty += i.quantity; e.bills.add(i.billId); e.taxable += i.taxable; e.tax += i.taxAmt; e.gross += i.gross;
      map.set(k, e);
    }
    const rows = [...map.values()].sort((a, b) => a.code - b.code || a.rate - b.rate);
    const sh = newSheet("Product summary");
    ["Product", "HSN", "GST %", "Qty", "Bills", "Taxable value", "GST", "Value incl. GST"].forEach((h, i) => setCell(sh, i + 1, 1, { v: h, s: STYLE.HEADER }));
    rows.forEach((r, i) => {
      const y = i + 2;
      setCell(sh, 1, y, { v: r.name, s: STYLE.TEXT }); setCell(sh, 2, y, { v: r.hsn, s: STYLE.TEXT });
      setCell(sh, 3, y, { v: r.rate, s: STYLE.NUM }); setCell(sh, 4, y, { v: r.qty, s: STYLE.INT });
      setCell(sh, 5, y, { v: r.bills.size, s: STYLE.INT }); setCell(sh, 6, y, { v: round2(r.taxable), s: STYLE.NUM });
      setCell(sh, 7, y, { v: round2(r.tax), s: STYLE.NUM }); setCell(sh, 8, y, { v: round2(r.gross), s: STYLE.NUM });
    });
    const t = rows.length + 2;
    const sum = (f: (r: (typeof rows)[number]) => number) => round2(rows.reduce((s, r) => s + f(r), 0));
    setCell(sh, 1, t, { v: "Total", s: STYLE.BOLD_TEXT }); setCell(sh, 2, t, { v: "", s: STYLE.BOLD_TEXT }); setCell(sh, 3, t, { v: "", s: STYLE.BOLD_TEXT });
    setCell(sh, 4, t, { v: sum((r) => r.qty), s: STYLE.BOLD_INT });
    setCell(sh, 5, t, { v: new Set(items.map((i) => i.billId)).size, s: STYLE.BOLD_INT });
    setCell(sh, 6, t, { v: sum((r) => r.taxable), s: STYLE.NUM }); setCell(sh, 7, t, { v: sum((r) => r.tax), s: STYLE.NUM }); setCell(sh, 8, t, { v: sum((r) => r.gross), s: STYLE.NUM });
    [34, 12, 8, 10, 8, 16, 14, 16].forEach((w, i) => sh.colWidths.set(i + 1, w));
    sh.freeze = "A2";
    const bytes = buildXlsx([sh]);
    return new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
      headers: { "Content-Type": XLSX_TYPE, "Content-Disposition": `attachment; filename="uploaded-sales-by-product-${month || "all"}.xlsx"` },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
