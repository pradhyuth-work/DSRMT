import { toCsv } from "@/lib/api";
import { STATES } from "@/lib/gst";
import { irpDocNumber } from "@/lib/invoice-series";
import { round2 } from "@/lib/money";
import { zip } from "@/lib/xlsx";
import { itcPng } from "@/lib/itc-image";
import { SELLER } from "@/lib/seller";
import { istDay, linesOf, loadMonth, purchaseRegisterTable, purchaseSummaryTable, salesRegisterTable, type Line, type TaxInvoice } from "@/lib/tax-reports";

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

export async function buildGstPack(month: string, origin: string): Promise<Uint8Array> {
  const { live, cancelled } = await loadMonth(month);
  const { lines, incomplete } = linesOf(live);
  const b2b = lines.filter((l) => l.gstin);
  const b2c = lines.filter((l) => !l.gstin);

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
    }),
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

  const reg = salesRegisterTable(live);
  const pur = await purchaseRegisterTable(month);
  const enc = new TextEncoder();
  const files: { name: string; data: Uint8Array }[] = [
    ["b2b.csv", b2bCsv], ["b2cs.csv", b2csCsv], ["docs.csv", docsCsv],
    ["hsn(B2B).csv", toCsv(hsnHeader, hsnRows(b2b))], ["hsn(B2C).csv", toCsv(hsnHeader, hsnRows(b2c))],
    ["sales-register.csv", toCsv(reg.header, reg.rows)], ["gstr3b-itc.csv", gstr3b], ["purchase-register.csv", toCsv(pur.header, pur.rows)],
  ].map(([name, text]) => ({ name, data: enc.encode(text) }));
  // The ITC picture (same figures as gstr3b-itc.csv). If it can't be drawn the rest of the pack still downloads.
  const problems = [...incomplete.map((x) => `Left out of the files (no MRP): ${x}`)];
  try { files.push({ name: `ITC-${month}.png`, data: await itcPng(month, itc, SELLER.legalName, origin) }); } catch { problems.push("The ITC picture could not be drawn this time: the figures are in gstr3b-itc.csv"); }
  if (problems.length > 0) files.push({ name: "notes.txt", data: enc.encode(`${problems.join("\r\n")}\r\n`) });
  return zip(files);
}
