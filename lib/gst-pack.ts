import { toCsv } from "@/lib/api";
import { STATES } from "@/lib/gst";
import { irpDocNumber } from "@/lib/invoice-series";
import { round2 } from "@/lib/money";
import { zip } from "@/lib/xlsx";
import { itcPng } from "@/lib/itc-image";
import { SELLER } from "@/lib/seller";
import { creditLines, istDay, linesOf, loadCreditNotes, loadMonth, purchaseRegisterTable, purchaseSummaryTable, type Line, type TaxInvoice } from "@/lib/tax-reports";

/**
 * The month's GST submission pack, one ZIP: b2b, b2cs, docs, hsn(B2B), hsn(B2C) in the GSTR-1 offline-tool
 * CSV layouts, plus the sales register and the ITC / GSTR-3B figures with the purchase register behind them.
 * Covers invoices made in the app and bills uploaded from other series.
 */

const gstDate = (d: Date) => istDay(d).split("-").reverse().join("-");
const pos = (code: string) => `${code}-${STATES.find((s) => s.code === code)?.name ?? ""}`;
// Packs are filed as pieces, as in the Target hsn files (the product unit NOS and PCS both become PCS-PIECES).
const UQC: Record<string, string> = { NOS: "PCS-PIECES", PCS: "PCS-PIECES", PAC: "PAC-PACKS", KGS: "KGS-KILOGRAMS", BOX: "BOX-BOX", BDL: "BDL-BUNDLES" };
const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
const group = <T,>(xs: T[], key: (x: T) => string): T[][] => {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return [...m.values()];
};

/** Invoice number as in Target's b2b.csv and as sent to the e-invoice portal: MTR-312, MLB-1623. docs.csv uses a slash (MTR/312). */
const docNo = (inv: TaxInvoice) => irpDocNumber(inv.invoiceNumber!);
const docsNo = (inv: TaxInvoice) => docNo(inv).replace(/-(?=\d+$)/, "/");
const seriesOf = (n: string) => n.replace(/[\s/-]*\d+$/, "");
const numOf = (n: string) => Number.parseInt(/(\d+)$/.exec(n)?.[1] ?? "0", 10);

function hsnRows(lines: Line[]) {
  return group(lines, (l) => `${l.hsn}|${l.rate}|${l.uqc}`).map((ls) => [
    // Total Value = taxable + tax, as in the Target hsn files (not the invoice value).
    ls[0].hsn, "", UQC[ls[0].uqc] ?? ls[0].uqc, sum(ls.map((l) => l.qty)), sum(ls.map((l) => l.taxable + l.igst + l.cgst + l.sgst)), sum(ls.map((l) => l.taxable)),
    sum(ls.map((l) => l.igst)), sum(ls.map((l) => l.cgst)), sum(ls.map((l) => l.sgst)), 0, ls[0].rate,
  ]);
}

const SLABS = [5, 18, 40] as const;
const n2 = (n: number) => (n === 0 ? "0.00" : String(round2(n)));

/**
 * The sales register in Target's "Sales Register (With Tax Breakup)" text layout: tab separated, one line per
 * invoice, taxable / SGST / CGST in the 5%, 18% and 40% slabs, round off, net amount, terms and how it was paid.
 */
function salesRegisterTxt(month: string, lines: Line[]): { name: string; text: string; notes: string[] } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dmy = (d: number) => `${String(d).padStart(2, "0")}-${String(m).padStart(2, "0")}-${y}`;
  const notes: string[] = [];
  const invoices = group(lines, (l) => l.inv.id).sort((a, b) => {
    const [ia, ib] = [a[0].inv, b[0].inv];
    return istDay(ia.billedAt!).localeCompare(istDay(ib.billedAt!)) || seriesOf(docNo(ia)).localeCompare(seriesOf(docNo(ib))) || numOf(ia.invoiceNumber!) - numOf(ib.invoiceNumber!);
  });
  const sums = new Array(16).fill(0) as number[]; // 5%: taxable sgst cgst | 18% | 40% | round off | net | cash card upi sret others
  const out: string[] = [
    "VARASIDHI ENTERPRISES\t",
    `Sales Register (With Tax Breakup) From ${dmy(1)} To ${dmy(last)}\t`,
    "",
    "INV DATE\tINV NO\tCUSTOMER NAME\tGSTIN\tTAXABLE VALUE\tSGST 2.5%\tCGST 2.5%\tTAXABLE VALUE\tSGST 9%\tCGST 9%\tTAXABLE VALUE\tSGST 20%\tCGST 20%\tROUND OFF\tNET AMOUNT\tTERMS\tCASH\tCARD\tUPI\tSRET/REF\tOTHERS\t",
    "\t\t\t\tGST 5.0%\t\t\tGST 18%\t\t\tGST 40%\t\t\t\t\t\t\t\t\t\t\t",
    "",
  ];
  for (const ls of invoices) {
    const inv = ls[0].inv;
    const cols: number[] = [];
    for (const rate of SLABS) {
      const sl = ls.filter((l) => l.rate === rate);
      cols.push(sum(sl.map((l) => l.taxable)), sum(sl.map((l) => l.sgst)), sum(sl.map((l) => l.cgst)));
    }
    const other = ls.filter((l) => !SLABS.includes(l.rate as 5 | 18 | 40));
    if (other.length) notes.push(`${inv.invoiceNumber}: ${[...new Set(other.map((l) => l.rate))].join("/")}% is not a slab in the register layout (5, 18, 40): left out of that line`);
    if (ls.some((l) => l.igst)) notes.push(`${inv.invoiceNumber}: IGST is not a column in the register layout`);
    const exact = sum(ls.map((l) => l.taxable + l.tax));
    const net = inv.totalAmount;
    const cash = !inv.credit && (inv.uploaded || (inv.paidAmount ?? 0) >= net - 0.5);
    // A credit note is a minus line, put in the SRET/REF column.
    const row = [...cols, round2(net - exact), net, cash ? net : 0, 0, 0, inv.credit ? net : 0, cash || inv.credit ? 0 : net];
    row.forEach((v, i) => (sums[i] += v));
    out.push([
      istDay(inv.billedAt!).split("-").reverse().join("-"), inv.invoiceNumber, inv.outlet.name, ls[0].gstin,
      ...cols.map(n2), n2(row[9]), String(net), inv.credit ? "SRet" : cash ? "Cash" : "Credit", ...row.slice(11).map(n2),
    ].join("\t") + "\t");
  }
  out.push("", ["", "", "Net Totals", "", ...sums.slice(0, 9).map(n2), n2(sums[9]), String(round2(sums[10])), "", ...sums.slice(11).map(n2)].join("\t") + "\t");
  return { name: `SL01${String(m).padStart(2, "0")}${String(y).slice(2)}.TXT`, text: out.join("\r\n") + "\r\n", notes };
}

export async function buildGstPack(month: string, origin: string): Promise<Uint8Array> {
  const { live, cancelled } = await loadMonth(month);
  const { lines: sales, incomplete } = linesOf(live);
  const credits = await loadCreditNotes(month);
  const returns = creditLines(credits);
  // Net of returns everywhere except b2b: a GSTIN buyer's return is filed on its own in cdnr.csv.
  const lines = [...sales, ...returns];
  const b2b = sales.filter((l) => l.gstin);
  const b2c = lines.filter((l) => !l.gstin);
  const cdnr = returns.filter((l) => l.gstin);
  const cdnrCsv = toCsv(
    ["GSTIN/UIN of Recipient", "Receiver Name", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Reverse Charge", "Note Supply Type", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"],
    group(cdnr, (l) => `${l.inv.id}|${l.rate}`).map((ls) => [ls[0].gstin, ls[0].inv.outlet.name, ls[0].inv.invoiceNumber, gstDate(ls[0].inv.billedAt!), "C", pos(ls[0].pos), "N", "Regular B2B", -ls[0].inv.totalAmount, "", ls[0].rate, -sum(ls.map((l) => l.taxable)), 0]),
  );

  const b2bCsv = toCsv(
    ["GSTIN/UIN of Recipient", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"],
    group(b2b, (l) => `${l.inv.id}|${l.rate}`).map((ls) => [ls[0].gstin, docNo(ls[0].inv), gstDate(ls[0].inv.billedAt!), ls[0].inv.totalAmount, pos(ls[0].pos), "N", "", "Regular B2B", "", ls[0].rate, sum(ls.map((l) => l.taxable)), 0]),
  );
  const b2csCsv = toCsv(
    ["Type", "Place Of Supply", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
    group(b2c, (l) => `${l.pos}|${l.rate}`).map((ls) => ["OE", pos(ls[0].pos), ls[0].rate, sum(ls.map((l) => l.taxable)), 0, ""]),
  );
  const hsnHeader = ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount", "Rate"];

  // Documents issued: one row per series, numbers in order, cancelled ones counted in the total.
  const issued = [...live, ...cancelled];
  const cancelledIds = new Set(cancelled.map((i) => i.id));
  const docsCsv = toCsv(
    ["Nature of Document", "Sr.No.From", "Sr.No.To", "Total Number", "Cancelled"],
    group(issued, (i) => seriesOf(docNo(i))).map((is) => {
      const sorted = [...is].sort((a, b) => numOf(a.invoiceNumber!) - numOf(b.invoiceNumber!));
      return ["Invoice for Outward Supply", docsNo(sorted[0]), docsNo(sorted[sorted.length - 1]), sorted.length, sorted.filter((i) => cancelledIds.has(i.id)).length];
    }).concat(credits.length ? [["Credit Note", credits[0].number.replace("-", "/"), credits[credits.length - 1].number.replace("-", "/"), credits.length, 0]] : []),
  );

  // ITC (GSTR-3B 4): all purchase tax from the month's supplier bills, as in Target's "All other ITC" line.
  const ps = await purchaseSummaryTable(month);
  const total = ps.rows.find((r) => r[0] === "TOTAL");
  const itc = { igst: Number(total?.[6] ?? 0), cgst: Number(total?.[7] ?? 0), sgst: Number(total?.[8] ?? 0) };
  const gstr3b = toCsv(
    ["Part", "Details", "Taxable value", "IGST", "CGST", "SGST/UT Tax", "Cess"],
    [
      ["3.1", "(a) Outward taxable supplies (other than zero rated, nil rated and exempted)", sum(lines.map((l) => l.taxable)), sum(lines.map((l) => l.igst)), sum(lines.map((l) => l.cgst)), sum(lines.map((l) => l.sgst)), 0],
      ["4(A)", "(5) All other ITC", "", itc.igst, itc.cgst, itc.sgst, 0],
      ["4(B)", "ITC Reversed", "", 0, 0, 0, 0],
      ["4(C)", "Net ITC Available (A-B)", "", itc.igst, itc.cgst, itc.sgst, 0],
      ["4(D)", "As per Section 17(5)", "", 0, 0, 0, 0],
    ],
  );

  const reg = salesRegisterTxt(month, lines);
  const pur = await purchaseRegisterTable(month);
  const enc = new TextEncoder();
  const files: { name: string; data: Uint8Array }[] = [
    ["b2b.csv", b2bCsv], ["b2cs.csv", b2csCsv], ["cdnr.csv", cdnrCsv], ["docs.csv", docsCsv],
    ["hsn(B2B).csv", toCsv(hsnHeader, hsnRows([...b2b, ...cdnr]))], ["hsn(B2C).csv", toCsv(hsnHeader, hsnRows(b2c))],
    [reg.name, reg.text], ["gstr3b-itc.csv", gstr3b], ["purchase-register.csv", toCsv(pur.header, pur.rows)],
  ].map(([name, text]) => ({ name, data: enc.encode(text) }));
  // The ITC picture (same figures as gstr3b-itc.csv). If it can't be drawn the rest of the pack still downloads.
  const problems = [...incomplete.map((x) => `Left out of the files (no MRP): ${x}`), ...reg.notes];
  try { files.push({ name: `ITC-${month}.png`, data: await itcPng(month, itc, SELLER.legalName, origin) }); } catch { problems.push("The ITC picture could not be drawn this time: the figures are in gstr3b-itc.csv"); }
  if (problems.length > 0) files.push({ name: "notes.txt", data: enc.encode(`${problems.join("\r\n")}\r\n`) });
  return zip(files);
}
