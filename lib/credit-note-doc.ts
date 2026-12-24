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
import { wrap } from "@/lib/invoice-pdf";
import { esc, printDocument } from "@/lib/invoice-print";

const PER_PAGE = 20; // rows on a page that carries on to the next
const LAST_PDF = 15, LAST_PRINT = 12; // the last page also holds the totals and the signature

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
function chunks(rows: Row[], lastMax: number): Row[][] {
  const pages: Row[][] = [];
  let from = 0;
  while (rows.length - from > lastMax) {
    // An earlier page keeps at least one line back, so the last page is never empty.
    let to = from + Math.min(PER_PAGE, rows.length - from - 1);
    if (to - from > 1 && "bill" in rows[to - 1]) to -= 1;
    pages.push(rows.slice(from, to));
    from = to;
  }
  pages.push(rows.slice(from));
  return pages;
}

// Laid out like the tax invoice (lib/invoice-pdf.ts): details strip, customer card, tinted table header, totals on
// the right above a footer row with the IRN, QR code and signature.
function pdfPages(v: Note): PdfPage[] {
  const M = 28, R = A5.w - M;
  const T = M + 6, E = R - 6; // every left-hand text starts at T, every right-hand figure ends at E
  const ROW_H = 14, TABLE_Y = 224, FOOT_TOP = 509, QR = 60;
  const parts = chunks(v.rows, LAST_PDF);
  return parts.map((rows, p) => {
    const pg = new PdfPage();
    pg.image(M, 26, 38, 38);
    pg.text(M + 46, 40, "VARASIDHI ENTERPRISES", 14, { bold: true });
    pg.text(M + 46, 50, `${SELLER.addr1}, ${SELLER.addr2},`, 6.5, { gray: true });
    pg.text(M + 46, 58, `${SELLER.location} ${SELLER.pincode}`, 6.5, { gray: true });
    pg.text(M + 46, 67, `GSTIN: ${SELLER.gstin}`, 7, { bold: true });
    pg.text(E, 34, "CREDIT NOTE", 8, { bold: true, align: "right" });
    pg.text(E, 51, v.n.number, 17, { bold: true, align: "right" });
    if (parts.length > 1) pg.text(E, 68, `PAGE ${p + 1} OF ${parts.length}`, 6.5, { bold: true, align: "right" });
    pg.line(M, 80, R, 80, 1.5);

    pg.fill(M, 82, R - M, 34);
    ([["DATE", ist(v.n.noteDate, false), T], ["AGAINST INVOICE", v.against, M + 100], ["PLACE OF SUPPLY", v.pos, M + 270]] as const).forEach(([l, val, x]) => {
      pg.text(x, 94, l, 5.5, { gray: true });
      pg.text(x, 106, val, 8, { bold: true });
    });

    pg.fill(M, 124, R - M, 62);
    pg.fill(M, 124, 2, 62, true);
    pg.text(T, 133, "CUSTOMER", 5.5, { gray: true });
    pg.text(T, 144, fit(v.n.outlet.name, 9, R - M - 16, true), 9, { bold: true });
    pg.text(T, 155, fit(v.address, 7, R - M - 16), 7);
    if (v.n.buyerGstin) pg.text(T, 167, `GSTIN: ${v.n.buyerGstin}`, 7, { bold: true });
    pg.text(T, v.n.buyerGstin ? 179 : 167, fit(`Reason: ${v.n.reason}`, 7, R - M - 16, true), 7, { bold: true });

    pg.fill(M, 198, R - M, 14);
    pg.line(M, 198, R, 198, 1.2);
    pg.line(M, 212, R, 212, 1.2);
    const cols: [string, number][] = [["QTY", M + 228], ["RATE", M + 280], ["GST%", M + 310], ["AMOUNT", E]];
    pg.text(T, 207, "#", 6, { bold: true });
    pg.text(M + 18, 207, "DESCRIPTION", 6, { bold: true });
    pg.text(M + 142, 207, "HSN", 6, { bold: true });
    cols.forEach(([l, x]) => pg.text(x, 207, l, 6, { bold: true, align: "right" }));
    rows.forEach((r, i) => {
      const y = TABLE_Y + i * ROW_H;
      pg.line(M, y + 5, R, y + 5, 0.3, true);
      if ("bill" in r) { pg.text(T, y, `INVOICE ${r.bill}`, 7, { bold: true }); return; }
      pg.text(T, y, String(r.n), 7, { gray: true });
      pg.text(M + 18, y, fit(r.name, 7.5, 118, true), 7.5, { bold: true });
      pg.text(M + 142, y, r.hsn, 7);
      [String(r.qty), inr2(r.rate), String(r.gst)].forEach((t, k) => pg.text(cols[k][1], y, t, 7, { align: "right" }));
      pg.text(cols[3][1], y, inr2(r.amt), 7.5, { bold: true, align: "right" });
    });
    if (p < parts.length - 1) {
      pg.text(E, 572, "CONTINUED", 5.5, { align: "right", gray: true });
      return pg;
    }

    // Totals block, sitting just above the footer row.
    const L = M + 244;
    const top = FOOT_TOP - 6 - (8 + v.totals.length * 9 + 6 + 28);
    pg.line(M, top, R, top, 1.5);
    let y = top + 16;
    v.totals.forEach(([l, val]) => { pg.text(L + 6, y, l, 7); pg.text(E, y, val, 7, { align: "right" }); y += 9; });
    pg.rect(L, y - 3, R - L, 28, 1.2);
    pg.text(L + 6, y + 6, "CREDIT AMT", 6.5, { bold: true });
    pg.text(E, y + 20, `Rs ${inr2(v.n.totalAmount)}`, 12, { bold: true, align: "right" });
    pg.fill(M, y - 3, 225, 28);
    pg.text(T, y + 6, "AMOUNT IN WORDS", 5.5, { gray: true });
    wrap(rupeesInWords(v.n.totalAmount), 7.5, 213, 2, true).forEach((t, i) => pg.text(T, y + 15 + i * 8, t, 7.5, { bold: true }));

    // Footer row: e-invoice details and QR code on the left, signature on the right.
    pg.line(M, FOOT_TOP, R, FOOT_TOP, 0.4, true);
    if (v.n.irn && !v.n.irnTest) {
      pg.text(T, FOOT_TOP + 11, "IRN", 5.5, { gray: true });
      pg.text(T, FOOT_TOP + 20, v.n.irn.slice(0, 40), 6, { bold: true });
      pg.text(T, FOOT_TOP + 28, v.n.irn.slice(40), 6, { bold: true });
      pg.text(T, FOOT_TOP + 44, "ACK NO", 5.5, { gray: true });
      pg.text(T + 28, FOOT_TOP + 44, `${v.n.ackNo ?? ""}   ${v.n.ackDate ?? ""}`, 6.5, { bold: true });
      if (v.qr && pngToGray(Buffer.from(v.qr, "base64"))) pg.qr(M + 170, FOOT_TOP + 5, QR);
    }
    pg.text(E, FOOT_TOP + 20, "For VARASIDHI ENTERPRISES", 7.5, { bold: true, align: "right" });
    pg.line(E - 110, FOOT_TOP + 50, E, FOOT_TOP + 50, 0.4, true);
    pg.text(E, FOOT_TOP + 58, "AUTHORISED SIGNATORY", 5.5, { align: "right", gray: true });
    return pg;
  });
}

export async function creditNotePdf(id: string): Promise<{ name: string; pdf: Buffer }> {
  return renderCreditNotePdf(await loadNote(id));
}

export function renderCreditNotePdf(v: Note): { name: string; pdf: Buffer } {
  const qr = v.qr ? pngToGray(Buffer.from(v.qr, "base64")) : null;
  return { name: `${v.n.number}.pdf`, pdf: buildPdf(pdfPages(v), Buffer.from(LOGO_PNG_BASE64, "base64"), v.n.number, qr) };
}

export async function creditNotePrintHtml(id: string): Promise<string> {
  return renderCreditNoteHtml(await loadNote(id));
}

export function renderCreditNoteHtml(v: Note): string {
  const parts = chunks(v.rows, LAST_PRINT);
  const cell = (t: string, right = true) => `<div${right ? ' style="text-align:right"' : ""}>${t}</div>`;
  const grid = "padding-left:8px;padding-right:8px;display:grid;grid-template-columns:14px minmax(0,1fr) 46px 36px 52px 30px 62px;gap:3px";
  const sheets = parts.map((rows, p) => `<div class="sheet"><div class="page">
<div style="display:flex;justify-content:space-between;gap:12px;border-bottom:3px solid #000;padding-bottom:8px">
<div style="display:flex;gap:10px"><img src="/invoice-logo-sq.png" style="width:48px;height:48px" alt=""><div><div style="font-weight:700;font-size:16px;white-space:nowrap">VARASIDHI ENTERPRISES</div>
<div style="font-size:8px;color:#555">${esc(SELLER.addr1)}, ${esc(SELLER.addr2)},<br>${esc(SELLER.location)} ${SELLER.pincode}</div><div style="font-weight:700">GSTIN: ${SELLER.gstin}</div></div></div>
<div style="text-align:right;padding-right:8px"><div style="font-weight:700;letter-spacing:.14em">CREDIT NOTE</div><div style="font-weight:700;font-size:22px;white-space:nowrap">${esc(v.n.number)}</div>${parts.length > 1 ? `<div class="lbl">PAGE ${p + 1} OF ${parts.length}</div>` : ""}</div></div>
<div style="background:#f0f0f0;padding:7px 8px;margin-top:5px;display:grid;grid-template-columns:auto 1fr auto;gap:8px 18px">
<div><div class="lbl">DATE</div><b>${ist(v.n.noteDate, false)}</b></div><div><div class="lbl">AGAINST INVOICE</div><b>${esc(v.against)}</b></div><div><div class="lbl">PLACE OF SUPPLY</div><b>${esc(v.pos)}</b></div></div>
<div style="background:#f0f0f0;border-left:3px solid #000;padding:6px 8px 6px 5px;margin:8px 0"><div class="lbl">CUSTOMER</div><b style="font-size:10.5px">${esc(v.n.outlet.name)}</b><br>${esc(v.address)}<br>${v.n.buyerGstin ? `<b>GSTIN: ${esc(v.n.buyerGstin)}</b><br>` : ""}<b>Reason:</b> ${esc(v.n.reason)}</div>
<div style="${grid};font-weight:700;font-size:7px;border-top:2px solid #000;border-bottom:2px solid #000;padding-top:4px;padding-bottom:4px">${cell("#", false)}${cell("DESCRIPTION", false)}${cell("HSN", false)}${cell("QTY")}${cell("RATE")}${cell("GST%")}${cell("AMOUNT")}</div>
<div style="flex:1;min-height:0">${rows.map((r) => "bill" in r ? `<div style="padding:4px 8px 2px;border-bottom:1px solid #bbb"><b>INVOICE ${esc(r.bill)}</b></div>` : `<div style="${grid};padding-top:3px;padding-bottom:3px;border-bottom:1px solid #bbb">${cell(String(r.n), false)}${cell(`<b>${esc(r.name)}</b>`, false)}${cell(esc(r.hsn), false)}${cell(String(r.qty))}${cell(inr2(r.rate))}${cell(String(r.gst))}${cell(inr2(r.amt))}</div>`).join("")}</div>
${p < parts.length - 1 ? `<div class="lbl" style="text-align:right;padding-right:8px">CONTINUED</div>` : `<div style="border-top:3px solid #000;padding-top:7px;display:grid;grid-template-columns:1.3fr 1fr;gap:14px;align-items:end">
<div style="background:#f0f0f0;padding:5px 8px"><div class="lbl">AMOUNT IN WORDS</div><b>${esc(rupeesInWords(v.n.totalAmount))}</b></div>
<div>${v.totals.map(([l, val]) => `<div style="display:flex;justify-content:space-between;padding:0 8px"><span>${l}</span><span>${val}</span></div>`).join("")}<div style="border:2px solid #000;padding:3px 6px;margin-top:4px;text-align:right"><div class="lbl" style="text-align:left">CREDIT AMT</div><b style="font-size:17px;white-space:nowrap">Rs ${inr2(v.n.totalAmount)}</b></div></div></div>
<div style="display:flex;align-items:flex-end;gap:12px;border-top:1px solid #999;margin-top:8px;padding-top:6px;font-size:7px">
<div style="flex:1;min-width:0;padding-left:8px">${v.n.irn && !v.n.irnTest ? `<div style="word-break:break-all"><span class="lbl">IRN</span> <b>${esc(v.n.irn)}</b></div><div><span class="lbl">ACK NO</span> <b>${esc(v.n.ackNo ?? "")} &nbsp; ${esc(v.n.ackDate ?? "")}</b></div>` : ""}</div>
${v.qr ? `<img src="data:image/png;base64,${v.qr}" alt="E-invoice QR code" style="width:22mm;height:22mm;image-rendering:pixelated;flex:0 0 auto">` : ""}
<div style="width:38%;text-align:right;padding-right:8px"><b style="font-size:8.5px">For VARASIDHI ENTERPRISES</b><div style="border-top:1px solid #888;margin-top:22px;padding-top:2px" class="lbl">AUTHORISED SIGNATORY</div></div></div>`}
</div></div>`);
  return printDocument(v.n.number, sheets);
}
