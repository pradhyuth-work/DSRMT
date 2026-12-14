import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/api";
import { round2 } from "@/lib/money";
import { computeLine, splitTax, HOME_STATE, type TaxMode } from "@/lib/gst";
import { irpDocNumber } from "@/lib/invoice-series";
import { creditNotesReady } from "@/lib/credit-ready";
import { perLabel, type QtyUnit } from "@/lib/purchase";

export const REPORT_TYPES = ["gstr1", "gstr3b", "sales-register", "hsn", "einvoice-status", "cancelled", "purchase-register", "purchase-summary"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

const include = { outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } } satisfies Prisma.InvoiceInclude;
/** `uploaded` marks a bill made elsewhere and uploaded as CSV (ExternalBill): always B2C, Karnataka. */
export type TaxInvoice = Prisma.InvoiceGetPayload<{ include: typeof include }> & { uploaded?: boolean; credit?: boolean };

const IST = "Asia/Kolkata";
export const istDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: IST });
export const istDisplay = (d: Date) => istDay(d).split("-").reverse().join("-");

/** Start (inclusive) and end (exclusive) of a "YYYY-MM" month in India time. */
export function monthRange(month: string): { gte: Date; lt: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Month must be YYYY-MM");
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { gte: new Date(`${month}-01T00:00:00+05:30`), lt: new Date(`${next}-01T00:00:00+05:30`) };
}

/** An uploaded bill dressed as an invoice so every report below treats it like any other B2C bill. */
function externalAsInvoice(b: Prisma.ExternalBillGetPayload<{ include: { items: { include: { product: true } } } }>): TaxInvoice {
  return {
    id: b.id, invoiceNumber: b.invoiceNumber, billedAt: b.billDate, totalAmount: b.totalAmount, taxMode: "MRP", posBill: false,
    placeOfSupply: "29", fulfilmentStatus: "DISPATCHED", einvExportedAt: null, uploaded: true,
    outlet: { name: b.buyer, gstNumber: null },
    items: b.items.map((it) => ({
      id: it.id, unitPrice: it.rate, subtotal: it.gross, quantity: it.quantity, gstRate: it.gstRate, mrp: it.mrp, hsnCode: it.hsnCode, taxable: it.taxable, taxAmt: it.taxAmt, product: it.product,
    })),
  } as unknown as TaxInvoice;
}

/** Invoices made in the app in the month, plus bills uploaded from other series (cancelled ones are listed apart; they are not reported as sales). */
export async function loadMonth(month: string): Promise<{ live: TaxInvoice[]; cancelled: TaxInvoice[] }> {
  const { gte, lt } = monthRange(month);
  const rows = await prisma.invoice.findMany({
    where: { billedOutside: false, invoiceNumber: { not: null }, billedAt: { gte, lt } },
    include,
    orderBy: { billedAt: "asc" },
  });
  const cancelled = await prisma.invoice.findMany({
    where: { billedOutside: false, fulfilmentStatus: "CANCELLED", invoiceNumber: { not: null }, cancelledAt: { gte, lt } },
    include,
  });
  const uploaded = (await prisma.externalBill.findMany({
    where: { billDate: { gte, lt } },
    include: { items: { include: { product: true }, orderBy: { id: "asc" } } },
  })).map(externalAsInvoice);
  const live = [...rows.filter((r) => r.fulfilmentStatus !== "CANCELLED"), ...uploaded].sort((a, b) => a.billedAt!.getTime() - b.billedAt!.getTime());
  return { live, cancelled };
}

const creditInclude = { outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } } satisfies Prisma.CreditNoteInclude;
export type TaxCreditNote = Prisma.CreditNoteGetPayload<{ include: typeof creditInclude }>;

/** Credit notes dated in the month. */
export async function loadCreditNotes(month: string): Promise<TaxCreditNote[]> {
  if (!(await creditNotesReady())) return [];
  return prisma.creditNote.findMany({ where: { noteDate: monthRange(month) }, include: creditInclude, orderBy: { seq: "asc" } });
}

/** A credit note's lines as minus sales, so netting is plain addition wherever it applies. */
export function creditLines(notes: TaxCreditNote[]): Line[] {
  return notes.flatMap((n) => {
    const gstin = n.buyerGstin ?? "";
    const inv = { id: n.id, invoiceNumber: n.number, billedAt: n.noteDate, totalAmount: -n.totalAmount, taxMode: "MRP", posBill: false, paidAmount: 0, outlet: n.outlet, credit: true } as unknown as TaxInvoice;
    return n.items.map((it): Line => {
      const taxable = round2(it.subtotal - it.taxAmt);
      const sp = splitTax(it.taxAmt, n.placeOfSupply);
      return {
        inv, name: it.product.name, hsn: (it.hsnCode ?? "").trim(), uqc: it.product.uqc, qty: -it.quantity, mrp: it.mrp, price: it.unitPrice, rate: it.gstRate,
        taxable: -taxable, tax: -it.taxAmt, cgst: -sp.cgst, sgst: -sp.sgst, igst: -sp.igst, total: -it.subtotal, pos: n.placeOfSupply, gstin,
      };
    });
  });
}

export interface Line {
  inv: TaxInvoice;
  name: string;
  hsn: string;
  uqc: string;
  qty: number;
  mrp: number | null;
  price: number;
  rate: number;
  taxable: number;
  tax: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  pos: string;
  gstin: string;
}

/** Per-line figures: the snapshot taken at billing, or worked out now for a line that has none. */
export function linesOf(invoices: TaxInvoice[]): { lines: Line[]; incomplete: string[] } {
  const lines: Line[] = [];
  const incomplete: string[] = [];
  for (const inv of invoices) {
    const gstin = (inv.outlet.gstNumber ?? "").trim().toUpperCase();
    const pos = /^[0-9]{2}/.test(gstin) ? gstin.slice(0, 2) : inv.placeOfSupply;
    for (const it of inv.items) {
      const rate = it.gstRate ?? it.product.gstRate;
      // Tax is the snapshot taken at billing (worked on MRP), or worked out now for a line that has none.
      const base =
        it.taxable != null && it.taxAmt != null
          ? { tax: it.taxAmt }
          : computeLine(inv.taxMode as TaxMode, it.unitPrice, it.quantity, rate, it.mrp ?? it.product.mrp);
      if (!base) {
        incomplete.push(`${inv.invoiceNumber}: ${it.product.name} has no MRP`);
        continue;
      }
      // Taxable value as Target reports it (and as the returns have been filed): what the line is billed at, less its tax.
      const t = { taxable: round2(it.subtotal - base.tax), tax: base.tax };
      const sp = splitTax(t.tax, pos);
      lines.push({
        inv, name: it.product.name, hsn: (it.hsnCode ?? it.product.hsnCode ?? "").trim(), uqc: it.product.uqc, qty: it.quantity,
        mrp: it.mrp ?? it.product.mrp, price: it.unitPrice, rate, taxable: t.taxable, tax: t.tax, ...sp, // An uploaded bill carries its real line value (Rate x Qty + GST); the others keep taxable + tax.
        total: inv.uploaded ? round2(it.subtotal) : round2(t.taxable + t.tax), pos, gstin,
      });
    }
  }
  return { lines, incomplete };
}

const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
type Row = (string | number | null)[];
export interface Table { name: string; header: string[]; rows: Row[] }

const group = <T,>(xs: T[], key: (x: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};

export function gstr1Tables(live: TaxInvoice[], cancelled: TaxInvoice[], credits: TaxCreditNote[] = []): { tables: Table[]; notes: string[] } {
  const { lines: sales, incomplete } = linesOf(live);
  const returns = creditLines(credits);
  const lines = [...sales, ...returns];
  // A return by a GSTIN buyer is its own CDNR row; one by any other buyer comes off B2CS.
  const b2b = sales.filter((l) => l.gstin);
  const cdnrRows: Row[] = [...group(returns.filter((l) => l.gstin), (l) => `${l.inv.id}|${l.rate}`).values()].map((ls) => [
    ls[0].gstin, ls[0].inv.outlet.name, ls[0].inv.invoiceNumber, istDisplay(ls[0].inv.billedAt!), -ls[0].inv.totalAmount, ls[0].pos, ls[0].rate,
    -sum(ls.map((l) => l.taxable)), -sum(ls.map((l) => l.igst)), -sum(ls.map((l) => l.cgst)), -sum(ls.map((l) => l.sgst)),
  ]);
  const b2c = lines.filter((l) => !l.gstin);

  const b2bRows: Row[] = [];
  for (const [, ls] of group(b2b, (l) => `${l.inv.id}|${l.rate}`)) {
    const l0 = ls[0];
    b2bRows.push([l0.gstin, l0.inv.outlet.name, irpDocNumber(l0.inv.invoiceNumber!), istDisplay(l0.inv.billedAt!), l0.inv.totalAmount, l0.pos, l0.rate, sum(ls.map((l) => l.taxable)), sum(ls.map((l) => l.igst)), sum(ls.map((l) => l.cgst)), sum(ls.map((l) => l.sgst))]);
  }
  const b2csRows: Row[] = [];
  for (const [, ls] of group(b2c, (l) => `${l.pos}|${l.rate}`)) {
    b2csRows.push([ls[0].pos === HOME_STATE ? "Intra-State" : "Inter-State", ls[0].pos, ls[0].rate, sum(ls.map((l) => l.taxable)), sum(ls.map((l) => l.igst)), sum(ls.map((l) => l.cgst)), sum(ls.map((l) => l.sgst))]);
  }
  const hsnRows: Row[] = [];
  for (const [, ls] of group(lines, (l) => `${l.hsn}|${l.rate}|${l.uqc}`)) {
    hsnRows.push([ls[0].hsn, ls[0].uqc, sum(ls.map((l) => l.qty)), sum(ls.map((l) => l.total)), sum(ls.map((l) => l.taxable)), ls[0].rate, sum(ls.map((l) => l.igst)), sum(ls.map((l) => l.cgst)), sum(ls.map((l) => l.sgst))]);
  }
  // One row per series (MTR, MLB, ...): numbers in order, cancelled ones counted with their series.
  const seriesOf = (n: string) => n.replace(/\s*\d+$/, "");
  const numOf = (n: string) => Number.parseInt(n.slice(seriesOf(n).length), 10) || 0;
  const all = live.map((i) => i.invoiceNumber!).concat(cancelled.map((i) => i.invoiceNumber!).filter(Boolean));
  const cancelledNums = new Set(cancelled.map((i) => i.invoiceNumber!));
  const docRows: Row[] = [...group(all, seriesOf).values()].map((ns) => {
    const sorted = [...ns].sort((a, b) => numOf(a) - numOf(b));
    return ["Invoices for outward supply", sorted[0], sorted[sorted.length - 1], sorted.length, sorted.filter((n) => cancelledNums.has(n)).length];
  });

  if (credits.length > 0) docRows.push(["Credit note", credits[0].number, credits[credits.length - 1].number, credits.length, 0]);

  const notes = [
    "Covers invoices made in this app (MTR series) and bills uploaded from other series (B2C, Karnataka). Other bills written in Target or the bill book are reported from there.",
    "Credit notes (MTC series) are counted in the month they are dated: GSTIN buyers under CDNR, others netted off B2CS; HSN is net of them.",
    "HSN is as entered per product. If your return needs 6-digit HSN, edit the product's HSN code.",
    ...incomplete.map((x) => `Left out (no tax data): ${x}`),
  ];
  return {
    tables: [
      { name: "B2B", header: ["GSTIN", "Receiver", "Invoice no", "Date", "Invoice value", "Place of supply", "Rate %", "Taxable value", "IGST", "CGST", "SGST"], rows: b2bRows },
      { name: "CDNR", header: ["GSTIN", "Receiver", "Note no", "Date", "Note value", "Place of supply", "Rate %", "Taxable value", "IGST", "CGST", "SGST"], rows: cdnrRows },
      { name: "B2CS", header: ["Supply type", "Place of supply", "Rate %", "Taxable value", "IGST", "CGST", "SGST"], rows: b2csRows },
      { name: "HSN", header: ["HSN", "UQC", "Quantity", "Total value", "Taxable value", "Rate %", "IGST", "CGST", "SGST"], rows: hsnRows },
      { name: "Docs issued", header: ["Nature of document", "From", "To", "Total number", "Cancelled"], rows: docRows },
      { name: "Notes", header: ["Note"], rows: notes.map((n) => [n]) },
    ],
    notes,
  };
}

export function gstr3bTable(live: TaxInvoice[], credits: TaxCreditNote[] = []): Table {
  const { lines: sales, incomplete } = linesOf(live);
  const lines = [...sales, ...creditLines(credits)];
  return {
    name: "GSTR-3B 3.1",
    header: ["Nature of supply", "Taxable value", "IGST", "CGST", "SGST", "Cess"],
    rows: [
      ["(a) Outward taxable supplies (other than zero rated, nil rated, exempt)", sum(lines.map((l) => l.taxable)), sum(lines.map((l) => l.igst)), sum(lines.map((l) => l.cgst)), sum(lines.map((l) => l.sgst)), 0],
      ...incomplete.map((x): Row => [`Left out (no tax data): ${x}`, null, null, null, null, null]),
    ],
  };
}

export function salesRegisterTable(live: TaxInvoice[], credits: TaxCreditNote[] = []): Table {
  const { lines: sales, incomplete } = linesOf(live);
  const lines = [...sales, ...creditLines(credits)];
  return {
    name: "Sales register",
    header: ["Date", "Invoice no", "Outlet", "GSTIN", "Place of supply", "Type", "Tax option", "HSN", "Item", "Qty", "MRP", "Rate", "Taxable", "CGST", "SGST", "IGST", "Line total", "Invoice total"],
    rows: [
      ...lines.map((l): Row => [istDisplay(l.inv.billedAt!), l.inv.invoiceNumber, l.inv.outlet.name, l.gstin || "", l.pos, l.inv.credit ? "Credit note" : l.inv.uploaded ? "Uploaded" : l.inv.posBill ? "POS" : "Order", l.inv.taxMode, l.hsn, l.name, l.qty, l.mrp, l.price, l.taxable, l.cgst, l.sgst, l.igst, l.total, l.inv.totalAmount]),
      ...incomplete.map((x): Row => [`Left out (no tax data): ${x}`]),
    ],
  };
}

export function hsnTable(live: TaxInvoice[], credits: TaxCreditNote[] = []): Table {
  return gstr1Tables(live, [], credits).tables.find((t) => t.name === "HSN")!;
}

/** Live IRN records only: test filings never appear in tax reports. */
export async function einvoiceStatusTable(live: TaxInvoice[], credits: TaxCreditNote[] = []): Promise<Table> {
  const records = await prisma.eInvoice.findMany({ where: { invoiceId: { in: live.map((i) => i.id) }, testMode: false } });
  const byBill = new Map(records.map((r) => [`${r.invoiceId}|${r.docNo}`, r]));
  const STATUS: Record<string, string> = { GENERATED: "IRN generated", CANCELLED: "IRN cancelled", FAILED: "Refused by the portal", UNKNOWN: "No clear reply: check", SENDING: "Being sent", CANCELLING: "Being cancelled" };
  return {
    name: "E-invoice status",
    header: ["Invoice no", "Date", "Outlet", "GSTIN", "Type", "JSON exported", "IRN", "Ack no", "E-way bill", "Status"],
    rows: [...credits.map((n): Row => [n.number, istDisplay(n.noteDate), n.outlet.name, n.buyerGstin ?? "", n.buyerGstin ? "B2B credit note" : "B2C credit note", "", n.irnTest ? "" : n.irn ?? "", n.irnTest ? "" : n.ackNo ?? "", "",
      !n.buyerGstin ? "B2C: no e-invoice needed" : n.irnStatus === "GENERATED" && !n.irnTest ? "IRN generated" : "Not filed"]), ...live.map((i): Row => {
      const gstin = (i.outlet.gstNumber ?? "").trim();
      const r = byBill.get(`${i.id}|${irpDocNumber(i.invoiceNumber!)}`);
      const status = r ? STATUS[r.status] ?? r.status : gstin ? (i.einvExportedAt ? "JSON made, IRN not recorded" : "Not filed") : "B2C: no e-invoice needed";
      return [i.invoiceNumber, istDisplay(i.billedAt!), i.outlet.name, gstin, gstin ? "B2B" : "B2C", i.einvExportedAt ? istDisplay(i.einvExportedAt) : "", r?.irn ?? "", r?.ackNo ?? "", r?.ewbNo ?? "", status];
    })],
  };
}

interface AuditRow { at: string; by: string; invoiceNumber: string; action: string; reason: string; numberReused: boolean }
export async function cancelledTable(month: string): Promise<Table> {
  const { gte, lt } = monthRange(month);
  const row = await prisma.appSetting.findUnique({ where: { key: "invoice_audit" } });
  let list: AuditRow[] = [];
  try { const p: unknown = JSON.parse(row?.value ?? "[]"); if (Array.isArray(p)) list = p as AuditRow[]; } catch { list = []; }
  return {
    name: "Cancelled invoices",
    header: ["When", "By", "Invoice no", "Action", "Reason", "Number reused"],
    rows: list.filter((a) => { const d = new Date(a.at); return d >= gte && d < lt; }).map((a): Row => [`${istDisplay(new Date(a.at))} ${new Date(a.at).toLocaleTimeString("en-IN", { timeZone: IST, hour: "2-digit", minute: "2-digit" })}`, a.by, a.invoiceNumber, a.action === "CANCEL" ? "Cancelled" : "Returned to Pending", a.reason, a.numberReused ? "Yes" : "No"]),
  };
}

/** Supplier bills dated in the month, one row per line, with the supplier's state deciding CGST+SGST or IGST. */
async function purchaseLines(month: string) {
  const bills = await prisma.purchase.findMany({
    where: { invoiceDate: monthRange(month) },
    include: { lines: { include: { product: { select: { name: true } } } } },
    orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
  });
  return bills.flatMap((bill) =>
    bill.lines.map((l) => ({ ...l, bill, pcs: l.quantityUnit === "PCS" ? l.packs : 0, cigPacks: l.quantityUnit === "PCS" ? 0 : l.packs,
      milles: l.quantityUnit === "PCS" ? 0 : Math.round(l.packs * l.sticksPerPack) / 1000, ...splitTax(l.taxAmt, bill.supplierGstin.slice(0, 2)) })),
  );
}

export async function purchaseRegisterTable(month: string): Promise<Table> {
  const lines = await purchaseLines(month);
  return {
    name: "Purchase register",
    header: ["Invoice date", "Supplier invoice no", "Supplier", "Supplier GSTIN", "Price option", "HSN", "Item", "Qty (M)", "Packs", "Pcs", "Price", "Price per", "MRP per pack / pc", "Rate %", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Amount"],
    rows: lines.map((l): Row => [istDisplay(l.bill.invoiceDate), l.bill.invoiceNo, l.bill.supplierName, l.bill.supplierGstin, l.bill.priceMode === "EXCLUSIVE" && l.mrp ? "EXCLUSIVE, tax on MRP" : l.bill.priceMode, l.hsnCode, l.product.name, l.milles, l.cigPacks, l.pcs, l.price, perLabel(l.priceUnit as QtyUnit), l.mrp, l.gstRate, l.taxable, l.cgst, l.sgst, l.igst, l.taxAmt, l.amount]),
  };
}

/** Purchases by HSN and rate with a total row: the input tax figures for GSTR-3B table 4. */
export async function purchaseSummaryTable(month: string): Promise<Table> {
  const lines = await purchaseLines(month);
  const row = (hsn: string, rate: number | null, ls: typeof lines): Row => [
    hsn, rate, sum(ls.map((l) => l.milles)), sum(ls.map((l) => l.cigPacks)), sum(ls.map((l) => l.pcs)), sum(ls.map((l) => l.taxable)),
    sum(ls.map((l) => l.igst)), sum(ls.map((l) => l.cgst)), sum(ls.map((l) => l.sgst)), sum(ls.map((l) => l.amount)),
  ];
  const rows = [...group(lines, (l) => `${l.hsnCode}|${l.gstRate}`).values()].map((ls) => row(ls[0].hsnCode, ls[0].gstRate, ls));
  if (rows.length) rows.push(row("TOTAL", null, lines));
  return { name: "Purchase summary", header: ["HSN", "Rate %", "Qty (M)", "Packs", "Pcs", "Taxable", "IGST", "CGST", "SGST", "Amount"], rows };
}
