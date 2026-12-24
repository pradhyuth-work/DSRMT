import { SELLER } from "@/lib/seller";
import { LOGO_PNG_BASE64 } from "@/lib/logo-data";
import { A5, PdfPage, buildPdf, fit, textWidth } from "@/lib/pdf";
import { ist, type loadInvoiceView } from "@/lib/invoice-view";
import { inr2, inrInt, rupeesInWords } from "@/lib/format-inr";
import { pngToGray } from "@/lib/png";

type View = Awaited<ReturnType<typeof loadInvoiceView>>;

// The QCOM invoice format on an A5 page: black, white and light grey only (printed on mono printers), a big invoice
// number top right, a tinted details strip, tinted party cards with a black bar, a tinted table header, and a footer
// row carrying the IRN, QR code, terms and the signature.
const M = 28;
const R = A5.w - M; // right edge
const T = M + 8; // every left-hand text starts here
const E = R - 8; // every right-hand figure ends here
const ROW_H = 14;
const TABLE_Y = 224; // baseline of the first line row
const ROWS_FULL = 22; // rows on a page that carries on to the next
const QR = 60; // the signed code is dense: keep it as large as the footer allows
const FOOT_H = 66; // the footer row: IRN, QR, terms, signature
const FOOT_TOP = 575 - FOOT_H; // y of the rule above the footer row

/** Word-wraps to the given width, at most `maxLines` lines. */
export function wrap(s: string, size: number, width: number, maxLines: number, bold = false): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of s.split(/\s+/).filter(Boolean)) {
    const t = cur ? `${cur} ${w}` : w;
    if (textWidth(t, size, bold) <= width || !cur) cur = t;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out.slice(0, maxLines);
}

/** Cuts a long unbroken string (an IRN) into lines of at most `width` points. */
function chop(s: string, size: number, width: number, bold: boolean): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (textWidth(cur + ch, size, bold) > width) { out.push(cur); cur = ch; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** The totals block's height and where it starts, worked out from the number of GST rate rows and total lines. */
function footerGeometry(v: View) {
  const n = Math.max(1, v.slabs.length);
  const left = 8 + 12 + 10 * n + 3 + 12 + 4 + 26; // GST box, items line, amount in words
  const lines = 1 + (v.intra ? 2 : 1) + (v.discount > 0 ? 1 : 0) + 1; // sub total, tax, discount, round off
  const right = 8 + lines * 9 + 6 + 28; // total lines, NET AMT box
  const top = FOOT_TOP - 6 - Math.max(left, right);
  const cap = Math.floor((top - 4 - (TABLE_Y + 5)) / ROW_H) + 1; // line rows that fit above the totals
  return { top, cap };
}

function header(pg: PdfPage, v: View, page: number, pages: number) {
  const { inv, o, pos, stateName, addr, ship, when, einv: e } = v;
  pg.image(M, 26, 38, 38);
  pg.text(M + 46, 40, "VARASIDHI ENTERPRISES", 14, { bold: true });
  pg.text(M + 46, 50, `${SELLER.addr1}, ${SELLER.addr2},`, 6.5, { gray: true });
  pg.text(M + 46, 58, `${SELLER.location} ${SELLER.pincode}`, 6.5, { gray: true });
  pg.text(M + 46, 67, `GSTIN: ${SELLER.gstin}`, 7, { bold: true });
  pg.text(E, 34, "TAX INVOICE", 8, { bold: true, align: "right" });
  // The invoice number gets whatever width the name leaves; a long number shrinks instead of running into it.
  let numSize = 17;
  const room = E - (M + 46 + textWidth("VARASIDHI ENTERPRISES", 14, true)) - 14;
  while (numSize > 9 && textWidth(v.invoiceNumber, numSize, true) > room) numSize -= 0.5;
  pg.text(E, 51, v.invoiceNumber, numSize, { bold: true, align: "right" });
  pg.text(E, 60, "ORIGINAL FOR RECIPIENT", 5.5, { align: "right", gray: true });
  if (e?.test) pg.text(E, 68, "TEST ONLY - NOT A VALID E-INVOICE", 6, { bold: true, align: "right" });
  else if (pages > 1) pg.text(E, 68, `PAGE ${page} OF ${pages}`, 6.5, { bold: true, align: "right" });
  if (e?.test && pages > 1) pg.text(E, 76, `PAGE ${page} OF ${pages}`, 6.5, { bold: true, align: "right" });
  pg.line(M, 80, R, 80, 1.5);

  // Details strip
  pg.fill(M, 82, R - M, 48);
  const cx = [M + 8, M + 100, M + 205, M + 290];
  const lab = (t: string, x: number, y: number) => pg.text(x, y, t, 5.5, { gray: true });
  const val = (t: string, x: number, y: number, w: number) => pg.text(x, y, fit(t, 8, w, true), 8, { bold: true });
  lab("INVOICE DATE", cx[0], 92); val(ist(when, false), cx[0], 102, 85);
  lab("PLACE OF SUPPLY", cx[1], 92); val(`${pos}${stateName ? ` - ${stateName}` : ""}`, cx[1], 102, 98);
  lab("REVERSE CHARGE", cx[2], 92); val("No", cx[2], 102, 80);
  lab("REP", cx[3], 92); val(inv.staff?.name ?? "", cx[3], 102, R - cx[3] - 6);
  lab("VEHICLE NO", cx[0], 114); val(inv.vehicleNo ?? "", cx[0], 124, 85);
  lab("DATE & TIME OF SUPPLY", cx[1], 114); val(ist(when, true), cx[1], 124, 98);
  if (e?.ewb) {
    lab("E-WAY BILL NO", cx[2], 114); val(e.ewb.no, cx[2], 124, 80);
    lab(e.ewb.validUpto ? "VALID UPTO" : "E-WAY BILL DATE", cx[3], 114); val(e.ewb.validUpto || e.ewb.date, cx[3], 124, R - cx[3] - 6);
  }

  // Billed to / shipped to: tinted cards with a black bar on the left
  const cw = (R - M - 12) / 2;
  [M, M + cw + 12].forEach((x, i) => {
    pg.fill(x, 138, cw, 52);
    pg.fill(x, 138, 2, 52, true);
    pg.text(x + 8, 147, i === 0 ? "BILLED TO" : "SHIPPED TO", 5.5, { gray: true });
    pg.text(x + 8, 156, fit(i === 0 ? o.name : ship.name, 9, cw - 14, true), 9, { bold: true });
    wrap(i === 0 ? addr : ship.addr, 7, cw - 14, 2).forEach((ln, k) => pg.text(x + 8, 165 + k * 8, ln, 7));
    if (o.gstNumber) pg.text(x + 8, 184, `GSTIN: ${o.gstNumber}`, 7, { bold: true });
  });

  // Table header: tint between two heavy rules
  pg.fill(M, 198, R - M, 14);
  pg.line(M, 198, R, 198, 1.2);
  pg.line(M, 212, R, 212, 1.2);
  const y = 207;
  pg.text(T, y, "#", 6, { bold: true });
  pg.text(T + 12, y, "DESCRIPTION", 6, { bold: true });
  pg.text(M + 124, y, "HSN", 6, { bold: true });
  COLS.forEach(([l, x]) => pg.text(M + x, y, l, 6, { bold: true, align: "right" }));
}

// Right edges of the number columns, measured from the left margin; AMOUNT ends at the right margin.
const COLS: [string, number][] = [["PKNG", 178], ["M.R.P", 206], ["QTY", 232], ["FREE", 252], ["RATE", 284], ["GST%", 306], ["AMOUNT", E - M]];

function lines(pg: PdfPage, v: View, from: number, to: number) {
  v.rows.slice(from, to).forEach((r, i) => {
    const y = TABLE_Y + i * ROW_H;
    pg.text(T, y, String(r.n), 7, { gray: true });
    // A long name shrinks a little, or takes two small lines inside the row, rather than being cut off: the pack size is at its end.
    let size = 7.5;
    while (size > 6.4 && textWidth(r.name, size, true) > 102) size -= 0.25;
    if (textWidth(r.name, size, true) <= 102) pg.text(T + 12, y, r.name, size, { bold: true });
    else {
      const [first, ...rest] = wrap(r.name, 6.2, 102, 9, true);
      pg.text(T + 12, y - 3, fit(first, 6.2, 102, true), 6.2, { bold: true });
      pg.text(T + 12, y + 3, fit(rest.join(" "), 6.2, 102, true), 6.2, { bold: true });
    }
    pg.text(M + 124, y, r.hsn, 7);
    const cells = [r.pk, inr2(r.mrp), inrInt(r.qty), "0", inr2(r.rate), String(r.gst)];
    cells.forEach((t, k) => pg.text(M + COLS[k][1], y, t, 7, { align: "right" }));
    pg.text(E, y, inr2(r.amt), 7.5, { bold: true, align: "right" });
    pg.line(M, y + 5, R, y + 5, 0.3, true);
  });
}

function footer(pg: PdfPage, v: View, hasQr: boolean) {
  const { intra, slabs, sumTax, half, subTotal, discount, round, net, rows, sumQty, mrpValue, einv: e } = v;
  const { top } = footerGeometry(v);
  pg.line(M, top, R, top, 1.5);

  // GST summary: boxed, figures under their headings
  const bw = 225;
  const cx = intra ? [T, M + 68, M + 99, M + 150, M + 178, M + 219] : [T, M + 68, M + 99, M + 150];
  const heads = intra ? ["GST %", "SALE VAL", "SGST %", "SGST AMT", "CGST %", "CGST AMT"] : ["GST %", "SALE VAL", "IGST %", "IGST AMT"];
  const bh = 12 + 10 * slabs.length + 3;
  pg.fill(M, top + 8, bw, 12);
  pg.rect(M, top + 8, bw, bh, 0.4);
  heads.forEach((h, i) => pg.text(cx[i], top + 16, h, 5.5, { bold: true, gray: true, align: i === 0 ? "left" : "right" }));
  slabs.forEach((x, k) => {
    const vals = intra
      ? [`${x.rate}.0`, inr2(x.saleVal), String(x.rate / 2), inr2(x.half), String(x.rate / 2), inr2(x.tax - x.half)]
      : [`${x.rate}.0`, inr2(x.saleVal), String(x.rate), inr2(x.tax)];
    vals.forEach((t, i) => pg.text(cx[i], top + 30 + k * 10, t, 7, { align: i === 0 ? "left" : "right" }));
  });
  let ly = top + 8 + bh + 10;
  pg.text(T, ly, `TOT ITEMS: ${rows.length}   TOT QTY: ${inrInt(sumQty)}   MRP VALUE: ${inr2(mrpValue)}`, 6.5, { bold: true });
  ly += 4;
  pg.fill(M, ly, bw, 26);
  pg.text(T, ly + 8, "AMOUNT IN WORDS", 5.5, { gray: true });
  wrap(rupeesInWords(net), 7.5, bw - 16, 2, true).forEach((t, i) => pg.text(T, ly + 17 + i * 8, t, 7.5, { bold: true }));

  // Totals column
  const L = M + 244;
  const tl = (label: string, val: string, y: number) => { pg.text(L + 8, y, label, 7); pg.text(E, y, val, 7, { align: "right" }); };
  let y = top + 16;
  tl("SUB TOTAL", inr2(subTotal), y); y += 9;
  if (intra) { tl("SGST AMT", inr2(half), y); y += 9; tl("CGST AMT", inr2(sumTax - half), y); y += 9; }
  else { tl("IGST AMT", inr2(sumTax), y); y += 9; }
  if (discount > 0) { tl("LESS: DISCOUNT", `-${inr2(discount)}`, y); y += 9; }
  tl("ROUND OFF", inr2(round), y);
  // NET AMT: black outline, no fill (a solid block smudges on mono printers).
  pg.rect(L, y + 6, R - L, 28, 1.2);
  pg.text(L + 8, y + 15, "NET AMT", 6.5, { bold: true });
  pg.text(E, y + 29, `Rs ${inr2(net)}`, 12, { bold: true, align: "right" });

  // Footer row: e-invoice details, QR code and terms on the left; signature on the right
  pg.line(M, FOOT_TOP, R, FOOT_TOP, 0.4, true);
  const fy = FOOT_TOP + 11;
  if (e) {
    pg.text(T, fy, "IRN", 5.5, { gray: true });
    chop(e.irn, 6.5, 156, true).slice(0, 3).forEach((t, i) => pg.text(T, fy + 8 + i * 8, t, 6.5, { bold: true }));
    pg.text(T, fy + 33, "ACK NO", 5.5, { gray: true });
    pg.text(T + 28, fy + 33, [e.ackNo, e.ackDate].filter(Boolean).join("   "), 6.5, { bold: true });
  }
  pg.text(T, FOOT_TOP + FOOT_H - 3, "TERMS", 5.5, { gray: true });
  pg.text(T + 22, FOOT_TOP + FOOT_H - 3, "Goods once sold will not be returned.", 6.5);
  if (e && hasQr) pg.qr(M + 170, FOOT_TOP + 5, QR);
  pg.text(E, FOOT_TOP + 20, "For VARASIDHI ENTERPRISES", 7.5, { bold: true, align: "right" });
  pg.line(E - 110, FOOT_TOP + 50, E, FOOT_TOP + 50, 0.4, true);
  pg.text(E, FOOT_TOP + 58, "AUTHORISED SIGNATORY", 5.5, { align: "right", gray: true });
}

function buildPages(v: View, hasQr: boolean): PdfPage[] {
  const cap = footerGeometry(v).cap;
  const spans: [number, number][] = [];
  const total = v.rows.length;
  let from = 0;
  for (;;) {
    const left = total - from;
    const last = left <= cap;
    // An earlier page keeps at least one line back, so the last page is never empty.
    const to = from + (last ? left : Math.min(ROWS_FULL, left - 1));
    spans.push([from, to]);
    from = to;
    if (last) break;
  }
  const pages = spans.map(([a, b], i) => {
    const pg = new PdfPage();
    header(pg, v, i + 1, spans.length);
    lines(pg, v, a, b);
    return pg;
  });
  footer(pages[pages.length - 1], v, hasQr);
  if (v.einv && !hasQr) pages[pages.length - 1].text(M + 164, FOOT_TOP + 30, "QR code could not be drawn here: use Print.", 5.5, { gray: true });
  return pages;
}

const qrImage = (v: View) => (v.einv?.qr ? pngToGray(Buffer.from(v.einv.qr, "base64")) : null);

/** The invoice pages as plain drawing commands (A5 points, y from the top) for painting on a canvas. */
export function invoiceLayout(v: View) {
  const qr = v.einv?.qr ? `data:image/png;base64,${v.einv.qr}` : null;
  return { w: A5.w, h: A5.h, qr, pages: buildPages(v, qr !== null).map((p) => p.cmds) };
}

export function renderInvoicePdf(v: View): Buffer {
  const qr = qrImage(v);
  const pages = buildPages(v, qr !== null);
  return buildPdf(pages, Buffer.from(LOGO_PNG_BASE64, "base64"), v.invoiceNumber, qr);
}
