import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { SELLER } from "@/lib/seller";
import { loadInvoiceView, ist } from "@/lib/invoice-view";
import { inr2, inrInt, rupeesInWords } from "@/lib/format-inr";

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
    const grid = "14px minmax(0,1fr) 46px 22px 40px 34px 22px 42px 24px 62px";
    const taxHead = intra
      ? `<div>SGST %</div><div>SGST AMT</div><div>CGST %</div><div>CGST AMT</div>`
      : `<div>IGST %</div><div>IGST AMT</div><div></div><div></div>`;
    const slabCols = "42px 1.5fr 36px 1.2fr 36px 1.2fr";
    const slabRows = slabs.map((x) => `<div style="display:grid;grid-template-columns:${slabCols};gap:2px;padding-top:3px;text-align:right"><div style="text-align:left">${x.rate}.0</div><div>${inr2(x.saleVal)}</div>${intra
      ? `<div>${x.rate / 2}</div><div>${inr2(x.half)}</div><div>${x.rate / 2}</div><div>${inr2(x.tax - x.half)}</div>`
      : `<div>${x.rate}</div><div>${inr2(x.tax)}</div><div></div><div></div>`}</div>`).join("");
    const tline = (l: string, v: string) => `<div style="display:flex;justify-content:space-between;padding:1px 0"><span>${l}</span><span>${v}</span></div>`;
    const taxLines = intra ? tline("SGST AMT", inr2(half)) + tline("CGST AMT", inr2(sumTax - half)) : tline("IGST AMT", inr2(sumTax));

    // QCOM invoice format, black and white only (printed on mono printers).
    const fld = (l: string, v: string, size = 9.5) => `<div style="min-width:0"><div class="lbl">${l}</div><div style="font-weight:700;font-size:${size}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(v)}&nbsp;</div></div>`;
    const ewbFields = einv?.ewb ? fld("E-WAY BILL NO", einv.ewb.no) + fld(einv.ewb.validUpto ? "VALID UPTO" : "E-WAY BILL DATE", einv.ewb.validUpto || einv.ewb.date) : "";
    const header = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;padding-bottom:8px;border-bottom:3px solid #000">
<div style="display:flex;gap:10px;align-items:flex-start;min-width:0">
<img src="/invoice-logo-sq.png" style="width:54px;height:54px;flex:0 0 auto" alt="">
<div><div style="font-weight:700;font-size:18px;letter-spacing:.04em;line-height:1.05;white-space:nowrap">VARASIDHI ENTERPRISES</div>
<div style="font-size:8px;margin-top:3px;color:#555">${esc(SELLER.addr1)}, ${esc(SELLER.addr2)},<br>${esc(SELLER.location)} ${SELLER.pincode}</div>
<div style="font-size:8.5px;margin-top:2px;font-weight:700">GSTIN: ${SELLER.gstin}</div></div></div>
<div style="text-align:right;flex:0 0 auto"><div style="font-weight:700;font-size:10px;letter-spacing:.18em">TAX INVOICE</div>
<div style="font-weight:700;font-size:24px;line-height:1.1;white-space:nowrap">${esc(invoiceNumber)}</div>
<div style="font-size:7px;letter-spacing:.08em;color:#555;margin-top:1px">ORIGINAL FOR RECIPIENT</div>${einv?.test ? `<div style="font-weight:700;font-size:8px;margin-top:2px">TEST ONLY — NOT VALID</div>` : ""}</div></div>
<div style="background:#f0f0f0;margin-top:5px;padding:7px 8px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px 8px">
${fld("INVOICE DATE", ist(when, false))}${fld("PLACE OF SUPPLY", `${pos}${stateName ? ` - ${stateName}` : ""}`)}${fld("REVERSE CHARGE", "No")}${fld("REP", inv.staff?.name ?? "")}
${fld("VEHICLE NO", inv.vehicleNo ?? "", 9)}${fld("DATE & TIME OF SUPPLY", ist(when, true), 9)}${ewbFields}</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:8px">
${["BILLED TO", "SHIPPED TO"].map((t) => `<div style="background:#f0f0f0;border-left:3px solid #000;padding:6px 8px"><div class="lbl">${t}</div><div style="font-weight:700;font-size:10.5px">${esc(t === "BILLED TO" ? o.name : ship.name)}</div><div style="font-size:8.5px">${esc(t === "BILLED TO" ? addr : ship.addr)}</div>${o.gstNumber ? `<div style="font-size:8.5px;margin-top:2px;font-weight:700">GSTIN: ${esc(o.gstNumber)}</div>` : ""}</div>`).join("")}</div>
<div class="row" style="margin-top:9px;padding:5px 0;background:#f0f0f0;border-top:2px solid #000;border-bottom:2px solid #000;font-weight:700;font-size:7px;letter-spacing:.05em">
<div style="padding-left:3px">#</div><div>DESCRIPTION</div><div>HSN</div><div style="text-align:right">PKNG</div><div style="text-align:right">M.R.P</div><div style="text-align:right">QTY</div><div style="text-align:right">FREE</div><div style="text-align:right">RATE</div><div style="text-align:right">GST%</div><div style="text-align:right;padding-right:3px">AMOUNT</div></div>`;
    const row = (r: (typeof rows)[number]) => `<div class="row" style="padding:4px 0;border-bottom:1px solid #bbb"><div style="color:#555;padding-left:3px">${r.n}</div><div style="font-weight:700">${esc(r.name)}</div><div>${esc(r.hsn)}</div><div style="text-align:right">${r.pk}</div><div style="text-align:right">${inr2(r.mrp)}</div><div style="text-align:right">${inrInt(r.qty)}</div><div style="text-align:right">0</div><div style="text-align:right">${inr2(r.rate)}</div><div style="text-align:right">${r.gst}</div><div style="text-align:right;font-weight:700;padding-right:3px">${inr2(r.amt)}</div></div>`;
    const qrBox = einv?.qr ? `<img src="data:image/png;base64,${einv.qr}" alt="E-invoice QR code" style="width:22mm;height:22mm;image-rendering:pixelated;flex:0 0 auto">` : "";
    const footer = `<div style="border-top:3px solid #000;padding-top:7px">
<div style="display:grid;grid-template-columns:1.3fr 1fr;gap:14px">
<div style="font-size:8px">
<div style="border:1px solid #999"><div style="display:grid;grid-template-columns:${slabCols};gap:2px;font-weight:700;font-size:6.5px;color:#555;padding:3px 3px;background:#f0f0f0;text-align:right"><div style="text-align:left">GST %</div><div>SALE VAL</div>${taxHead}</div>
<div style="padding:0 3px 4px">${slabRows}</div></div>
<div style="margin-top:6px;font-weight:700">TOT ITEMS: ${rows.length} &nbsp; TOT QTY: ${inrInt(sumQty)} &nbsp; MRP VALUE: ${inr2(mrpValue)}</div>
<div style="background:#f0f0f0;padding:5px 8px;margin-top:5px"><div class="lbl">AMOUNT IN WORDS</div><div style="font-weight:700;font-size:8px">${rupeesInWords(net)}</div></div></div>
<div style="display:flex;flex-direction:column;justify-content:space-between">
<div style="font-size:8.5px">${tline("SUB TOTAL", inr2(subTotal))}${taxLines}${discount > 0 ? tline("LESS: DISCOUNT", "-" + inr2(discount)) : ""}${tline("ROUND OFF", inr2(round))}</div>
<div style="border:2px solid #000;padding:4px 8px"><div style="font-size:7px;letter-spacing:.12em;font-weight:700">NET AMT</div><div style="font-weight:700;font-size:19px;text-align:right;white-space:nowrap">Rs ${inr2(net)}</div></div></div></div>
<div style="display:flex;align-items:flex-end;gap:12px;border-top:1px solid #999;margin-top:8px;padding-top:6px;font-size:7px;line-height:1.4">
<div style="flex:1;min-width:0">${einv ? `<div style="word-break:break-all"><span class="lbl">IRN</span> <b>${esc(einv.irn)}</b></div>
<div><span class="lbl">ACK NO</span> <b>${esc(einv.ackNo)}</b> &nbsp; <b>${esc(einv.ackDate)}</b></div>` : ""}
<div style="margin-top:3px"><span class="lbl">TERMS</span> Goods once sold will not be returned.</div></div>
${qrBox}
<div style="width:38%;text-align:right"><div style="font-weight:700;font-size:8.5px">For VARASIDHI ENTERPRISES</div><div style="border-top:1px solid #888;margin-top:22px;padding-top:2px;font-size:7px;letter-spacing:.1em;color:#555">AUTHORISED SIGNATORY</div></div></div></div>`;

    // Long bills continue on more sheets: the header repeats, and the totals go on the last one.
    const lastMax = 12;
    const fullMax = 22;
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
${i === chunks.length - 1 ? footer : `<div class="lbl" style="text-align:right;border-top:1px solid #999;padding-top:5px">CONTINUED — PAGE ${i + 1} OF ${chunks.length}</div>`}
</div></div>`).join("");

    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(invoiceNumber)}</title>
<style>
@page{size:A4 portrait;margin:0}
*{box-sizing:border-box}body{margin:0;background:#fff;color:#000;font-family:Barlow,Segoe UI,Arial,sans-serif;font-size:9px;line-height:1.35;print-color-adjust:exact;-webkit-print-color-adjust:exact}
.sheet{position:relative;width:210mm;height:148mm;overflow:hidden;break-after:page}.sheet:last-child{break-after:auto}
.page{position:absolute;top:0;left:0;width:148mm;height:210mm;padding:20px 22px 16px;display:flex;flex-direction:column;overflow:hidden;transform-origin:0 0;transform:translate(210mm,0) rotate(90deg)}
.lbl{font-size:6.5px;letter-spacing:.08em;color:#555}.row{display:grid;grid-template-columns:${grid};gap:2px}
@media screen{body{background:#e8e8e8;display:flex;flex-direction:column;align-items:center;gap:16px;padding:16px}.sheet{flex:0 0 auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.2)}}
</style></head><body>${pages}</body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
