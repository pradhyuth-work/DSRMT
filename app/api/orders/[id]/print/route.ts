import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { SELLER } from "@/lib/seller";
import { loadInvoiceView, f2, ist } from "@/lib/invoice-view";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Printable A5 tax invoice (HTML) for a bill made in the app. The client fetches it with the
 * bearer token and opens it in a new window to print or save as PDF.
 * Bills written outside the app have no GST invoice, so there is nothing to print for them.
 * Admin only (Billing mode).
 *
 * The A5 sheet is fed into the printer in landscape (long edge across), so each invoice page is
 * turned once and placed on the top 210 x 148 mm of an A4 print page, which is where that sheet is.
 * An A5 print page is only 148 mm wide and would cut the invoice in half.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { id } = await params;
    const { einv, inv, invoiceNumber, o, pos, intra, stateName, rows, sumTax, subTotal, sumQty, mrpValue, net, discount, round, slabs, addr, ship, when, half } = await loadInvoiceView(id);
    const grid = "16px 128px 50px 26px 38px 34px 26px 46px 30px 1fr";
    const taxHead = intra
      ? `<div>SGST %</div><div>SGST AMT</div><div>CGST %</div><div>CGST AMT</div>`
      : `<div>IGST %</div><div>IGST AMT</div><div></div><div></div>`;
    const slabRows = slabs.map((x) => `<div style="display:grid;grid-template-columns:.7fr 1.3fr .7fr 1fr .7fr 1fr;gap:2px;padding-top:2px"><div>${x.rate}.0</div><div>${f2(x.saleVal)}</div>${intra
      ? `<div>${x.rate / 2}</div><div>${f2(x.half)}</div><div>${x.rate / 2}</div><div>${f2(x.tax - x.half)}</div>`
      : `<div>${x.rate}</div><div>${f2(x.tax)}</div><div></div><div></div>`}</div>`).join("");
    const tline = (l: string, v: string, bold = false) => `<div style="display:flex;justify-content:space-between;padding:1px 0${bold ? ";font-weight:700" : ""}"><span>${l}</span><span>${v}</span></div>`;
    const taxLines = intra ? tline("SGST AMT", f2(half)) + tline("CGST AMT", f2(sumTax - half)) : tline("IGST AMT", f2(sumTax));

    // An e-invoice puts its numbers under the invoice details and its QR code beside them, in the header.
    const num = (l: string, v: string) => `<span style="margin-right:7px;white-space:nowrap"><span class="lbl">${l}</span> <b>${esc(v)}</b></span>`;
    const irnLines = einv
      ? `<div style="padding:3px 0;font-size:7px;line-height:1.4">
<div style="word-break:break-all"><span class="lbl">IRN</span> <b>${esc(einv.irn)}</b></div>
<div>${num("ACK NO", einv.ackNo)}${num("ACK DATE", einv.ackDate)}</div>
${einv.ewb ? `<div style="display:flex;flex-wrap:wrap">${num("EWB NO", einv.ewb.no)}${num("DATE", einv.ewb.date)}${num("VALID UPTO", einv.ewb.validUpto)}</div>` : ""}</div>`
      : "";
    const qrBox = einv?.qr
      ? `<img src="data:image/png;base64,${einv.qr}" alt="E-invoice QR code" style="width:30mm;height:30mm;image-rendering:pixelated;flex:0 0 auto;margin:3px 0">`
      : "";
    const header = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding-bottom:9px;border-bottom:2px solid #0F2B2A">
<div style="display:flex;gap:10px;align-items:center;min-width:0">
<img src="/varasidhi-logo.png" style="width:52px;height:52px;border-radius:12px;flex:0 0 auto" alt="">
<div><div style="font-weight:700;font-size:20px;letter-spacing:.07em;line-height:1;color:#0F2B2A">VARASIDHI ENTERPRISES</div>
<div style="font-size:8px;margin-top:4px;color:#3C4F4E">${esc(SELLER.addr1)}, ${esc(SELLER.addr2)},<br>${esc(SELLER.location)} ${SELLER.pincode}</div>
<div style="font-size:8.5px;margin-top:3px">GSTIN: <b>${SELLER.gstin}</b></div></div></div>
<div style="text-align:right"><div style="font-weight:700;font-size:15px;letter-spacing:.2em;color:#0F2B2A">TAX INVOICE</div>
<div style="font-size:7.5px;letter-spacing:.12em;color:#5A6D6C;margin-top:3px">ORIGINAL FOR RECIPIENT</div>${einv?.test ? `<div style="font-weight:700;font-size:8.5px;margin-top:3px">TEST ONLY — NOT VALID</div>` : ""}</div></div>
<div style="display:flex;gap:10px;align-items:center;border-bottom:${einv ? "1px solid #C9D3D2" : "0"}"><div style="flex:1;min-width:0">
<div style="display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid #C9D3D2">
<div style="padding:6px 8px 6px 0"><div class="lbl">INVOICE NO</div><div style="font-weight:700;font-size:13px">${esc(invoiceNumber)}</div></div>
<div style="padding:6px 8px"><div class="lbl">INVOICE DATE</div><div style="font-weight:700;font-size:11px">${ist(when, false)}</div></div>
<div style="padding:6px 8px"><div class="lbl">PLACE OF SUPPLY</div><div style="font-weight:600;font-size:10px">${esc(pos)}${stateName ? ` - ${esc(stateName)}` : ""}</div></div></div>
<div style="display:grid;grid-template-columns:repeat(4,1fr);border-bottom:1px solid #C9D3D2">
<div style="padding:5px 8px 5px 0"><div class="lbl">VEHICLE NO</div><div style="font-weight:600">${esc(inv.vehicleNo ?? "")}&nbsp;</div></div>
<div style="padding:5px 8px"><div class="lbl">DATE &amp; TIME OF SUPPLY</div><div style="font-weight:600">${ist(when, true)}</div></div>
<div style="padding:5px 8px"><div class="lbl">REVERSE CHARGE</div><div style="font-weight:600">No</div></div>
<div style="padding:5px 0 5px 8px"><div class="lbl">REP</div><div style="font-weight:600">${esc(inv.staff?.name ?? "")}</div></div></div>
${irnLines}</div>${qrBox}</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;padding:8px 0;border-bottom:1px solid #C9D3D2">
${["BILLED TO", "SHIPPED TO"].map((t) => `<div><div class="lbl" style="letter-spacing:.14em;margin-bottom:2px">${t}</div><div style="font-weight:700;font-size:10.5px">${esc(t === "BILLED TO" ? o.name : ship.name)}</div><div style="font-size:8.5px">${esc(t === "BILLED TO" ? addr : ship.addr)}</div>${o.gstNumber ? `<div style="font-size:8.5px;margin-top:2px">GSTIN: <b>${esc(o.gstNumber)}</b></div>` : ""}</div>`).join("")}</div>
<div class="row" style="margin-top:8px;padding:5px 0;border-top:1.5px solid #0F2B2A;border-bottom:1.5px solid #0F2B2A;font-weight:700;font-size:7px;letter-spacing:.06em">
<div>#</div><div>DESCRIPTION</div><div>HSN</div><div style="text-align:right">PKNG</div><div style="text-align:right">M.R.P</div><div style="text-align:right">QTY</div><div style="text-align:right">FREE</div><div style="text-align:right">RATE</div><div style="text-align:right">GST%</div><div style="text-align:right">AMOUNT</div></div>`;
    const row = (r: (typeof rows)[number]) => `<div class="row" style="padding:4px 0;border-bottom:1px solid #E3E9E8"><div style="color:#5A6D6C">${r.n}</div><div style="font-weight:600">${esc(r.name)}</div><div>${esc(r.hsn)}</div><div style="text-align:right">${r.pk}</div><div style="text-align:right">${f2(r.mrp)}</div><div style="text-align:right">${r.qty}</div><div style="text-align:right">0</div><div style="text-align:right">${f2(r.rate)}</div><div style="text-align:right">${r.gst}</div><div style="text-align:right;font-weight:700">${f2(r.amt)}</div></div>`;
    const footer = `<div style="display:grid;grid-template-columns:1.25fr 1fr;gap:14px;border-top:1.5px solid #0F2B2A;padding-top:8px">
<div style="font-size:8px">
<div style="display:grid;grid-template-columns:.7fr 1.3fr .7fr 1fr .7fr 1fr;gap:2px;font-weight:700;font-size:7px;color:#5A6D6C;padding-bottom:2px;border-bottom:1px solid #C9D3D2"><div>GST %</div><div>SALE VAL</div>${taxHead}</div>
${slabRows}
<div style="margin-top:7px">TOT ITEMS: <b>${rows.length}</b> &nbsp; TOT QTY: <b>${sumQty}</b> &nbsp; MRP VALUE: <b>${f2(mrpValue)}</b></div>
<div class="lbl" style="margin-top:7px">TERMS</div><div>Goods once sold will not be returned.</div></div>
<div style="display:flex;flex-direction:column;justify-content:space-between">
<div style="font-size:8.5px">${tline("SUB TOTAL", f2(subTotal))}${taxLines}${discount > 0 ? tline("LESS: DISCOUNT", "-" + f2(discount)) : ""}${tline("ROUND OFF", f2(round))}</div>
<div style="border:1.5px solid #0F2B2A;padding:6px 10px;display:flex;justify-content:space-between;align-items:baseline"><span style="font-size:8px;letter-spacing:.12em;font-weight:700">NET AMT</span><span style="font-weight:700;font-size:20px">₹ ${f2(net)}</span></div>
<div style="text-align:right;margin-top:24px"><div style="font-weight:700;font-size:8.5px">For VARASIDHI ENTERPRISES</div><div style="border-top:1px solid #8A9B9A;margin-top:18px;padding-top:2px;font-size:7px;letter-spacing:.1em;color:#5A6D6C">AUTHORISED SIGNATORY</div></div></div></div>`;

    // Long bills continue on more sheets: the header (with any QR code) repeats, and the totals go on the last one.
    const lastMax = einv ? 13 : 15;
    const fullMax = einv ? 20 : 24;
    const chunks: (typeof rows)[] = [];
    let rest = rows;
    while (rest.length > lastMax) {
      const take = Math.min(fullMax, rest.length - 1);
      chunks.push(rest.slice(0, take));
      rest = rest.slice(take);
    }
    chunks.push(rest);
    const pages = chunks.map((chunk, i) => `<div class="sheet"><div class="page">
${header}
<div style="flex:1;min-height:0;font-size:8.5px">
${chunk.map(row).join("")}
</div>
${i === chunks.length - 1 ? footer : `<div class="lbl" style="text-align:right;border-top:1px solid #C9D3D2;padding-top:5px">CONTINUED — PAGE ${i + 1} OF ${chunks.length}</div>`}
</div></div>`).join("");

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(invoiceNumber)}</title>
<style>
@page{size:A4 portrait;margin:0}
*{box-sizing:border-box}body{margin:0;background:#fff;color:#1B2B2A;font-family:Barlow,Segoe UI,Arial,sans-serif;font-size:9px;line-height:1.35}
.sheet{position:relative;width:210mm;height:148mm;overflow:hidden;break-after:page}.sheet:last-child{break-after:auto}
.page{position:absolute;top:0;left:0;width:148mm;height:210mm;padding:20px 22px 16px;display:flex;flex-direction:column;overflow:hidden;transform-origin:0 0;transform:translate(210mm,0) rotate(90deg)}
.lbl{font-size:7px;letter-spacing:.1em;color:#5A6D6C}.row{display:grid;grid-template-columns:${grid};gap:2px}
@media screen{body{background:#e8e8e8;display:flex;flex-direction:column;align-items:center;gap:16px;padding:16px}.sheet{flex:0 0 auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.2)}}
</style></head><body>${pages}</body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
