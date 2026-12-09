import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/api";
import { round2 } from "@/lib/money";
import { computeLine, type TaxMode } from "@/lib/gst";
import { DEFAULT_PREFIX } from "@/lib/invoice-series";
import type { ExternalBillCsvRow, ExternalBillPreviewBill, ExternalBillUploadInput, ExternalBillUploadResult } from "@/lib/types";

const ALIAS_KEY = "external_bill_aliases";
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** dd-mm-yyyy, dd/mm/yyyy, dd.mm.yyyy or yyyy-mm-dd -> "yyyy-mm-dd" (null if it is not a real date). */
export function parseBillDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let hit = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (hit) { d = +hit[1]; m = +hit[2]; y = +hit[3]; }
  else if ((hit = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) { y = +hit[1]; m = +hit[2]; d = +hit[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export async function loadAliases(): Promise<Record<string, string>> {
  const row = await prisma.appSetting.findUnique({ where: { key: ALIAS_KEY } });
  try {
    const p: unknown = JSON.parse(row?.value ?? "{}");
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, string>) : {};
  } catch {
    return {};
  }
}

interface PlannedBill {
  invoiceNumber: string;
  series: string;
  date: string;
  buyer: string;
  items: { productId: string; quantity: number; rate: number; taxMode: TaxMode; mrp: number | null; hsnCode: string | null; gstRate: number; gross: number; taxable: number; taxAmt: number }[];
}

/**
 * Checks an uploaded CSV and (unless dryRun) saves it. Rows with the same Series + Number are one bill.
 * Nothing is saved unless every row is clean; a bill that was uploaded before is skipped, not duplicated.
 */
export async function processExternalBills(input: ExternalBillUploadInput, userId: string): Promise<ExternalBillUploadResult> {
  const errors: { row: number; error: string }[] = [];
  const products = await prisma.product.findMany({ select: { id: true, name: true, gstRate: true, mrp: true, hsnCode: true, taxMode: true } });
  const byName = new Map(products.map((p) => [norm(p.name), p]));
  const byId = new Map(products.map((p) => [p.id, p]));
  const saved = await loadAliases();
  const given = Object.fromEntries(Object.entries(input.aliases ?? {}).map(([k, v]) => [norm(k), v]));
  const unmatched = new Set<string>();
  const flagged = new Set<string>();
  const warnings = new Set<string>();
  const appPrefix = (await prisma.appSetting.findUnique({ where: { key: "invoice_prefix" } }))?.value ?? DEFAULT_PREFIX;

  const defaultDate = input.defaultDate ? parseBillDate(input.defaultDate) : null;
  const bills = new Map<string, PlannedBill>();
  let lastDate: string | null = null;

  input.rows.forEach((r: ExternalBillCsvRow, i) => {
    const rowNum = i + 2; // the file's own row number (row 1 is the header)
    const series = r.series.trim().replace(/\s+/g, " ").toUpperCase();
    const number = /^\d+$/.test(r.number.trim()) ? String(Number(r.number.trim())) : r.number.trim();
    if (!series) return void errors.push({ row: rowNum, error: "Series is blank" });
    if (!number) return void errors.push({ row: rowNum, error: "NUMBER is blank" });
    if (series === appPrefix.toUpperCase()) return void errors.push({ row: rowNum, error: `${series} is the app's own invoice series: those bills are already in the reports` });
    const invoiceNumber = `${series} ${number}`;

    let date: string | null = null;
    if (r.date.trim()) {
      date = parseBillDate(r.date);
      if (!date) return void errors.push({ row: rowNum, error: `BillDate "${r.date}" is not a date (use dd-mm-yyyy)` });
      lastDate = date;
    } else {
      date = lastDate ?? defaultDate; // a blank date means "same as the row above"
      if (!date) return void errors.push({ row: rowNum, error: "BillDate is blank and there is no date above it: pick a date for such rows" });
    }
    if (!r.buyer.trim()) return void errors.push({ row: rowNum, error: "Buyer is blank" });
    if (!(r.qty > 0)) return void errors.push({ row: rowNum, error: "Qty must be more than 0" });
    if (!(r.rate > 0)) return void errors.push({ row: rowNum, error: "Rate must be more than 0" });

    const key = norm(r.product);
    const pid = given[key] ?? saved[key];
    const product = (pid ? byId.get(pid) : undefined) ?? byName.get(key);
    if (!product) { unmatched.add(r.product.trim()); return; }

    // Every uploaded bill is on MRP GST (Rate includes tax, tax worked on MRP), so the product must carry
// the details the GST extract needs. Reported once per product, not once per row.
    const lacks = [!product.hsnCode?.trim() && "HSN code", !(product.mrp && product.mrp > 0) && "MRP", !(product.gstRate > 0) && "GST rate"].filter(Boolean) as string[];
    if (lacks.length > 0) {
      if (!flagged.has(product.id)) { flagged.add(product.id); errors.push({ row: rowNum, error: `${product.name} has no ${lacks.join(" / ")} in Products: add it there, then check again` }); }
      return;
    }
    const taxMode: TaxMode = "MRP";
    // As in Target: Rate x Qty is the taxable value (price before tax); the GST is worked on the MRP (Rule 31D)
    // and added on top. Line value = Rate x Qty + GST.
    const base = computeLine(taxMode, r.rate, r.qty, product.gstRate, product.mrp)!;
    const taxable = round2(r.rate * r.qty);
    const t = { taxable, tax: base.tax, gross: round2(taxable + base.tax) };
    if (product.mrp && t.gross / r.qty > product.mrp + 0.005) warnings.add(`${product.name}: Rate ${r.rate} plus GST comes to ${round2(t.gross / r.qty)} a pack, above its MRP ${product.mrp} (e.g. row ${rowNum})`);

    let bill = bills.get(invoiceNumber);
    if (!bill) {
      bill = { invoiceNumber, series, date, buyer: r.buyer.trim().replace(/\s+/g, " "), items: [] };
      bills.set(invoiceNumber, bill);
    } else if (bill.date !== date || norm(bill.buyer) !== norm(r.buyer)) {
      return void errors.push({ row: rowNum, error: `${invoiceNumber} appears with a different date or buyer on another row` });
    }
    bill.items.push({ productId: product.id, quantity: r.qty, rate: r.rate, taxMode, mrp: product.mrp, hsnCode: product.hsnCode, gstRate: product.gstRate, gross: t.gross, taxable: t.taxable, taxAmt: t.tax });
  });

  const numbers = [...bills.keys()];
  const [dupApp, dupExt] = await Promise.all([
    prisma.invoice.findMany({ where: { invoiceNumber: { in: numbers } }, select: { invoiceNumber: true } }),
    prisma.externalBill.findMany({ where: { invoiceNumber: { in: numbers } }, select: { invoiceNumber: true } }),
  ]);
  for (const d of dupApp) errors.push({ row: 0, error: `${d.invoiceNumber} is already an invoice made in the app` });
  const exists = new Set(dupExt.map((d) => d.invoiceNumber));

  const preview: ExternalBillPreviewBill[] = [...bills.values()].map((b) => ({
    invoiceNumber: b.invoiceNumber,
    date: b.date,
    buyer: b.buyer,
    lines: b.items.length,
    gross: round2(b.items.reduce((s, l) => s + l.rate * l.quantity, 0)),
    total: Math.round(b.items.reduce((s, l) => s + l.gross, 0)),
    taxable: round2(b.items.reduce((s, l) => s + l.taxable, 0)),
    tax: round2(b.items.reduce((s, l) => s + l.taxAmt, 0)),
    status: exists.has(b.invoiceNumber) ? ("exists" as const) : ("new" as const),
  }));

  const fresh = [...bills.values()].filter((b) => !exists.has(b.invoiceNumber));
  const base = { dryRun: input.dryRun, bills: preview, unmatchedProducts: [...unmatched], errors, warnings: [...warnings], skipped: exists.size };
  if (input.dryRun) return { ...base, imported: 0 };
  if (errors.length > 0 || unmatched.size > 0) {
    throw new HttpError(400, `${errors.length + unmatched.size} problem${errors.length + unmatched.size === 1 ? "" : "s"} to fix first: nothing was saved`, { errors, unmatchedProducts: [...unmatched] });
  }

  const batchId = `ub-${Date.now().toString(36)}`;
  // Bulk inserts in chunks: one query per few hundred rows instead of one per bill,
  // so a month of bills (600+) saves in seconds instead of timing out.
  const chunk = <T,>(arr: T[], n: number) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
  const billRows: Prisma.ExternalBillCreateManyInput[] = [];
  const itemRows: Prisma.ExternalBillItemCreateManyInput[] = [];
  for (const b of fresh) {
    const id = randomUUID();
    billRows.push({
      id, invoiceNumber: b.invoiceNumber, series: b.series, billDate: new Date(`${b.date}T12:00:00+05:30`), buyer: b.buyer,
      totalAmount: Math.round(b.items.reduce((s, l) => s + l.gross, 0)), batchId, createdById: userId,
    });
    for (const it of b.items) itemRows.push({ ...it, billId: id });
  }
  try {
    for (const c of chunk(billRows, 500)) await prisma.externalBill.createMany({ data: c });
    for (const c of chunk(itemRows, 1000)) await prisma.externalBillItem.createMany({ data: c });
  } catch (e) {
    // Undo a half-saved batch so the file can simply be uploaded again.
    await prisma.externalBill.deleteMany({ where: { batchId } });
    throw e;
  }
  // Remember hand-picked product matches for the next upload.
  const merged = { ...saved, ...Object.fromEntries(Object.entries(given).filter(([, id]) => byId.has(id))) };
  const value = JSON.stringify(merged);
  await prisma.appSetting.upsert({ where: { key: ALIAS_KEY }, update: { value }, create: { key: ALIAS_KEY, value } });
  return { ...base, imported: fresh.length };
}
