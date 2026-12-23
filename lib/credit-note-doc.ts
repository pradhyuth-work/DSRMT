// The credit note as a document: a PDF file and an A5 print sheet laid out like the tax invoice.
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/api";
import { SELLER } from "@/lib/seller";
import { round2 } from "@/lib/money";
import { splitTax, STATES } from "@/lib/gst";
import { requireCreditNotes } from "@/lib/credit-notes";
import { billsByItem, billsOf, type CreditedBill } from "@/lib/credit-ready";
import { A5, PdfPage, buildPdf, fit } from "@/lib/pdf";
import { LOGO_PNG_BASE64 } from "@/lib/logo-data";
import { pngToGray } from "@/lib/png";
import { qrFromGsp } from "@/lib/qr";
import { inr2, rupeesInWords } from "@/lib/format-inr";
import { ist } from "@/lib/invoice-view";
import { esc, printDocument } from "@/lib/invoice-print";

const PER_PAGE = 20;

interface Item { n: number; name: string; hsn: string; qty: number; rate: number; gst: number; amt: number }
/** A product line, or the heading of the bill the lines under it came from (only when there are several bills). */
type Row = Item | { bill: string };
const billLabel = (b: Pick<CreditedBill, "invoiceNumber" | "billedAt" | "createdAt">) => `${b.invoiceNumber} dated ${ist(b.billedAt ?? b.createdAt, false)}`;

async function loadNote(id: string) {
  await requireCreditNotes();
  const n = await prisma.creditNote.findUnique({
    where: { id },
    include: { invoice: true, outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } },
  });
  if (!n) throw new HttpError(404, "Credit note not found");
  const byItem = await billsByItem(n.items.map((i) => i.invoiceItemId));
  const bills = billsOf(n.items, byItem);
  const several = bills.length > 1;
  const ordered = several ? bills.flatMap((b) => n.items.filter((it) => byItem.get(it.invoiceItemId)?.id === b.id)) : n.items;
  const items = ordered.map((it, i): Item => {
    const amt = round2(it.subtotal - it.taxAmt);
    return { n: i + 1, name: it.product.name, hsn: it.hsnCode ?? "", qty: it.quantity, rate: amt / it.quantity, gst: it.gstRate, amt };
  });
  const rows: Row[] = several
    ? bills.flatMap((b): Row[] => [{ bill: billLabel(b) }, ...items.filter((_, i) => byItem.get(ordered[i].invoiceItemId)?.id === b.id)])
    : items;
  const taxable = round2(items.reduce((s, r) => s + r.amt, 0));
  const tax = round2(n.items.reduce((s, i) => s + i.taxAmt, 0));
  const sp = splitTax(tax, n.placeOfSupply);
  const totals: [string, string][] = [["SUB TOTAL", inr2(taxable)], ...(sp.igst ? [["IGST AMT", inr2(sp.igst)] as [string, string]] : [["SGST AMT", inr2(sp.sgst)], ["CGST AMT", inr2(sp.cgst)]] as [string, string][]), ["ROUND OFF", inr2(round2(n.totalAmount - taxable - tax))]];
  const o = n.outlet;
  return {
    n, rows, totals,
    address: [o.address, [o.city, o.pincode].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    pos: `${n.placeOfSupply} - ${STATES.find((s) => s.code === n.placeOfSupply)?.name ?? ""}`,
    against: several ? `${bills.length} invoices, listed below` : billLabel(bills[0] ?? n.invoice),
    qr: n.irn && !n.irnTest ? qrFromGsp(n.qrImage) : null,
  };
}
type Note = Awaited<ReturnType<typeof loadNote>>;

/** Rows split into pages; a bill's heading never sits alone at the foot of one. */
function chunks(rows: Row[]): Row[][] {
  const pages: Row[][] = [[]];
  rows.forEach((r, i) => {
    const page = pages[pages.length - 1];
    if (page.length === PER_PAGE || ("bill" in r && page.length === PER_PAGE - 1 && i < rows.length - 1)) pages.push([r]);
    else page.push(r);
  });
  return pages;
}

function pdfPages(v: Note): PdfPage[] {
  const M = 28, R = A5.w - M;
  const parts = chunks(v.rows);
  return parts.map((rows, p) => {
    const pg = new PdfPage();
    pg.image(M, 26, 38, 38);
    pg.text(M + 46, 40, "VARASIDHI ENTERPRISES", 14, { bold: true });
    pg.text(M + 46, 50, `${SELLER.addr1}, ${SELLER.addr2},`, 6.5, { gray: true });
    pg.text(M + 46, 58, `${SELLER.location} ${SELLER.pincode}`, 6.5, { gray: true });
    pg.text(M + 46, 67, `GSTIN: ${SELLER.gstin}`, 7, { bold: true });
    pg.text(R, 34, "CREDIT NOTE", 8, { bold: true, align: "right" });
    pg.text(R, 51, v.n.number, 17, { bold: true, align: "right" });
    if (parts.length > 1) pg.text(R, 68, `PAGE ${p + 1} OF ${parts.length}`, 6.5, { bold: true, align: "right" });
    pg.line(M, 80, R, 80, 1.5);
    pg.fill(M, 84, R - M, 34);
    ([["DATE", ist(v.n.noteDate, false), M + 8], ["AGAINST INVOICE", v.against, M + 90], ["PLACE OF SUPPLY", v.pos, M + 255]] as const).forEach(([l, val, x]) => {
      pg.text(x, 96, l, 5.5, { gray: true });
      pg.text(x, 108, val, 8, { bold: true });
    });
    pg.text(M, 132, "CUSTOMER", 5.5, { gray: true });
    pg.text(M, 143, fit(v.n.outlet.name, 9, R - M, true), 9, { bold: true });
    pg.text(M, 153, fit(v.address, 7, R - M), 7);
    pg.text(M, 163, `${v.n.buyerGstin ? `GSTIN: ${v.n.buyerGstin}   ` : ""}Reason: ${fit(v.n.reason, 7, 180)}`, 7, { bold: true });
    pg.line(M, 172, R, 172, 1.2);
    const cols: [string, number][] = [["QTY", M + 238], ["RATE", M + 284], ["GST%", M + 312], ["AMOUNT", R]];
    pg.text(M, 182, "#", 6, { bold: true });
    pg.text(M + 14, 182, "DESCRIPTION", 6, { bold: true });
    pg.text(M + 150, 182, "HSN", 6, { bold: true });
    cols.forEach(([l, x]) => pg.text(x, 182, l, 6, { bold: true, align: "right" }));
    pg.line(M, 187, R, 187, 1.2);
    rows.forEach((r, i) => {
      const y = 199 + i * 13;
      if ("bill" in r) { pg.text(M, y, `INVOICE ${r.bill}`, 7, { bold: true }); return; }
      pg.text(M, y, String(r.n), 7, { gray: true });
      pg.text(M + 14, y, fit(r.name, 7.5, 130, true), 7.5, { bold: true });
      pg.text(M + 150, y, r.hsn, 7);
      [String(r.qty), inr2(r.rate), String(r.gst), inr2(r.amt)].forEach((t, k) => pg.text(cols[k][1], y, t, 7, { align: "right" }));
    });
    if (p < parts.length - 1) return pg;
    let y = 465;
    pg.line(M, y - 12, R, y - 12, 1.2);
    v.totals.forEach(([l, val]) => { pg.text(M + 244, y, l, 7); pg.text(R, y, val, 7, { align: "right" }); y += 9; });
    pg.rect(M + 244, y - 2, R - M - 244, 24, 1.2);
    pg.text(M + 250, y + 7, "CREDIT AMT", 6.5, { bold: true });
    pg.text(R - 6, y + 17, `Rs ${inr2(v.n.totalAmount)}`, 12, { bold: true, align: "right" });
    pg.text(M, 465, "AMOUNT IN WORDS", 5.5, { gray: true });
    pg.text(M, 476, fit(rupeesInWords(v.n.totalAmount), 7.5, 225, true), 7.5, { bold: true });
    if (v.n.irn && !v.n.irnTest) {
      pg.text(M, 525, "IRN", 5.5, { gray: true });
      pg.text(M, 533, v.n.irn.slice(0, 40), 6, { bold: true });
      pg.text(M, 541, v.n.irn.slice(40), 6, { bold: true });
      pg.text(M, 552, `ACK NO ${v.n.ackNo ?? ""}   ${v.n.ackDate ?? ""}`, 6.5);
      if (v.qr && pngToGray(Buffer.from(v.qr, "base64"))) pg.qr(M + 190, 515, 55);
    }
    pg.text(R, 532, "For VARASIDHI ENTERPRISES", 7.5, { bold: true, align: "right" });
    pg.line(R - 110, 564, R, 564, 0.4, true);
    pg.text(R, 572, "AUTHORISED SIGNATORY", 5.5, { align: "right", gray: true });
    return pg;
  });
}

export async function creditNotePdf(id: string): Promise<{ name: string; pdf: Buffer }> {
  const v = await loadNote(id);
  const qr = v.qr ? pngToGray(Buffer.from(v.qr, "base64")) : null;
  return { name: `${v.n.number}.pdf`, pdf: buildPdf(pdfPages(v), Buffer.from(LOGO_PNG_BASE64, "base64"), v.n.number, qr) };
}

export async function creditNotePrintHtml(id: string): Promise<string> {
  const v = await loadNote(id);
  const parts = chunks(v.rows);
  const cell = (t: string, right = true) => `<div${right ? ' style="text-align:right"' : ""}>${t}</div>`;
  const grid = "display:grid;grid-template-columns:14px minmax(0,1fr) 46px 36px 52px 30px 62px;gap:3px";
  const sheets = parts.map((rows, p) => `<div class="sheet"><div class="page">
<div style="display:flex;justify-content:space-between;gap:12px;border-bottom:3px solid #000;padding-bottom:8px">
<div style="display:flex;gap:10px"><img src="/invoice-logo-sq.png" style="width:48px;height:48px" alt=""><div><div style="font-weight:700;font-size:16px;white-space:nowrap">VARASIDHI ENTERPRISES</div>
<div style="font-size:8px;color:#555">${esc(SELLER.addr1)}, ${esc(SELLER.addr2)},<br>${esc(SELLER.location)} ${SELLER.pincode}</div><div style="font-weight:700">GSTIN: ${SELLER.gstin}</div></div></div>
<div style="text-align:right"><div style="font-weight:700;letter-spacing:.14em">CREDIT NOTE</div><div style="font-weight:700;font-size:22px;white-space:nowrap">${esc(v.n.number)}</div>${parts.length > 1 ? `<div class="lbl">PAGE ${p + 1} OF ${parts.length}</div>` : ""}</div></div>
<div style="background:#f0f0f0;padding:7px 8px;margin-top:6px"><b>Date:</b> ${ist(v.n.noteDate, false)} &nbsp; <b>Against invoice:</b> ${esc(v.against)}<br><b>Place of supply:</b> ${esc(v.pos)}</div>
<div style="margin:8px 0"><div class="lbl">CUSTOMER</div><b style="font-size:10.5px">${esc(v.n.outlet.name)}</b><br>${esc(v.address)}<br>${v.n.buyerGstin ? `<b>GSTIN: ${esc(v.n.buyerGstin)}</b> &nbsp; ` : ""}<b>Reason:</b> ${esc(v.n.reason)}</div>
<div style="${grid};font-weight:700;font-size:7px;border-top:2px solid #000;border-bottom:2px solid #000;padding:4px 0">${cell("#", false)}${cell("DESCRIPTION", false)}${cell("HSN", false)}${cell("QTY")}${cell("RATE")}${cell("GST%")}${cell("AMOUNT")}</div>
<div style="flex:1;min-height:0">${rows.map((r) => "bill" in r ? `<div style="padding:4px 0 2px;border-bottom:1px solid #bbb"><b>INVOICE ${esc(r.bill)}</b></div>` : `<div style="${grid};padding:3px 0;border-bottom:1px solid #bbb">${cell(String(r.n), false)}${cell(`<b>${esc(r.name)}</b>`, false)}${cell(esc(r.hsn), false)}${cell(String(r.qty))}${cell(inr2(r.rate))}${cell(String(r.gst))}${cell(inr2(r.amt))}</div>`).join("")}</div>
${p < parts.length - 1 ? `<div class="lbl" style="text-align:right">CONTINUED</div>` : `<div style="border-top:3px solid #000;padding-top:6px;display:flex;justify-content:space-between;gap:14px">
<div style="flex:1;min-width:0"><div class="lbl">AMOUNT IN WORDS</div><b>${esc(rupeesInWords(v.n.totalAmount))}</b>${v.n.irn && !v.n.irnTest ? `<div style="margin-top:6px;word-break:break-all"><span class="lbl">IRN</span> <b>${esc(v.n.irn)}</b><br><span class="lbl">ACK NO</span> <b>${esc(v.n.ackNo ?? "")} ${esc(v.n.ackDate ?? "")}</b></div>` : ""}</div>
${v.qr ? `<img src="data:image/png;base64,${v.qr}" alt="E-invoice QR code" style="width:22mm;height:22mm;image-rendering:pixelated">` : ""}
<div style="width:36%">${v.totals.map(([l, val]) => `<div style="display:flex;justify-content:space-between"><span>${l}</span><span>${val}</span></div>`).join("")}<div style="border:2px solid #000;padding:3px 7px;margin-top:4px;text-align:right"><div class="lbl">CREDIT AMT</div><b style="font-size:17px;white-space:nowrap">Rs ${inr2(v.n.totalAmount)}</b></div></div></div>
<div style="text-align:right;margin-top:6px"><b>For VARASIDHI ENTERPRISES</b><div style="margin-top:22px" class="lbl">AUTHORISED SIGNATORY</div></div>`}
</div></div>`);
  return printDocument(v.n.number, sheets);
}
