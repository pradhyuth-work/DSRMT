"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Trash2, Upload } from "lucide-react";
import type { ExternalBillCsvRow, ExternalBillDTO, ExternalBillUploadResult, ExternalTaxOption, ProductDTO } from "@/lib/types";
import { formatMoney } from "@/lib/money";
import { ApiRequestError, api } from "./api-client";
import { Alert } from "./ui";
import { PageHead } from "./billing-ui";

/** Minimal CSV parser: comma-separated, double-quote escaping. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

const HEADS: Record<keyof ExternalBillCsvRow, string[]> = {
  date: ["billdate", "date"], series: ["series"], number: ["number", "no", "billno", "invoiceno"],
  buyer: ["buyer", "party", "customer"], product: ["product", "item"], rate: ["rate", "price"], qty: ["qty", "quantity"],
};
const num = (s: string) => Number.parseFloat(s.replace(/,/g, "").trim());

/** Reads the file by its column names (extra columns are ignored); falls back to the shared column order. */
function rowsFromCsv(text: string): ExternalBillCsvRow[] {
  const parsed = parseCsv(text.replace(/^﻿/, ""));
  if (parsed.length === 0) return [];
  const header = parsed[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const at = (k: keyof ExternalBillCsvRow, fallback: number) => { const i = header.findIndex((h) => HEADS[k].includes(h)); return i >= 0 ? i : fallback; };
  const idx = { date: at("date", 0), series: at("series", 1), number: at("number", 2), buyer: at("buyer", 3), product: at("product", 4), rate: at("rate", 5), qty: at("qty", 6) };
  return parsed.slice(1)
    .map((r) => ({
      date: r[idx.date]?.trim() ?? "", series: r[idx.series]?.trim() ?? "", number: r[idx.number]?.trim() ?? "", buyer: r[idx.buyer]?.trim() ?? "",
      product: r[idx.product]?.trim() ?? "", rate: num(r[idx.rate] ?? ""), qty: num(r[idx.qty] ?? ""),
    }))
    // Blank spacer rows, and total rows with no product, are not bills.
    .filter((r) => r.product !== "" || r.series !== "" || r.number !== "");
}

const OPTIONS: { id: ExternalTaxOption; label: string }[] = [
  { id: "PRODUCT", label: "As set on each product (same as normal bills)" },
  { id: "INCLUSIVE", label: "Price includes GST" },
  { id: "EXCLUSIVE", label: "Price is before GST" },
  { id: "MRP", label: "Price includes GST, tax worked on MRP" },
];

const dmy = (iso: string) => iso.split("-").reverse().join("-");
const thisMonth = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);

/**
 * Upload bills made elsewhere (another series) as CSV so they show in GSTR-1, GSTR-3B, HSN and the sales
 * register. Every bill is B2C. Nothing here touches stock, outlet balances or payments.
 */
export default function UploadBills({ products }: { products: ProductDTO[] }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ExternalBillCsvRow[]>([]);
  const [taxOption, setTaxOption] = useState<ExternalTaxOption>("PRODUCT");
  const [defaultDate, setDefaultDate] = useState("");
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ExternalBillUploadResult | null>(null);
  const [problems, setProblems] = useState<{ row: number; error: string }[]>([]);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [saved, setSaved] = useState<ExternalBillDTO[]>([]);

  const loadSaved = () => api.listExternalBills(month).then((r) => setSaved(r.bills)).catch(() => setSaved([]));
  useEffect(() => { void loadSaved(); }, [month]);

  async function onFile(f: File | undefined) {
    setResult(null); setProblems([]); setMsg(null); setAliases({});
    if (!f) return;
    setFileName(f.name);
    const parsed = rowsFromCsv(await f.text());
    setRows(parsed);
    if (parsed.length === 0) setMsg({ kind: "error", text: "No rows found in that file." });
  }

  async function run(dryRun: boolean) {
    setBusy(dryRun ? "check" : "save"); setMsg(null); setProblems([]);
    try {
      const res = await api.uploadExternalBills({ rows, taxOption, defaultDate: defaultDate || undefined, aliases, dryRun });
      setResult(res);
      setProblems(res.errors);
      if (!dryRun) {
        setMsg({ kind: "success", text: `${res.imported} bill${res.imported === 1 ? "" : "s"} saved${res.skipped ? `, ${res.skipped} skipped (already uploaded)` : ""}. They now appear in the tax reports.` });
        setRows([]); setFileName(""); setResult(null); if (fileRef.current) fileRef.current.value = "";
        void loadSaved();
      }
    } catch (e) {
      const d = e instanceof ApiRequestError ? (e.details as { errors?: { row: number; error: string }[] } | undefined) : undefined;
      if (d?.errors) setProblems(d.errors);
      setMsg({ kind: "error", text: e instanceof Error ? e.message : "Something went wrong" });
    }
    setBusy(null);
  }

  async function remove(b: ExternalBillDTO) {
    if (!window.confirm(`Remove ${b.invoiceNumber} (${b.buyer}) from the tax reports?`)) return;
    try { await api.deleteExternalBill(b.id); await loadSaved(); } catch (e) { setMsg({ kind: "error", text: e instanceof Error ? e.message : "Could not remove" }); }
  }

  const unmatched = result?.unmatchedProducts ?? [];
  const newBills = result?.bills.filter((b) => b.status === "new") ?? [];
  const ready = !!result && unmatched.length === 0 && problems.length === 0 && newBills.length > 0;

  return (
    <div className="space-y-4">
      <PageHead title="Upload bills" sub="For bills made elsewhere (another series). They show in GSTR-1, GSTR-3B, HSN and the sales register as B2C. Stock and balances are not touched." />
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}

      <div className="card space-y-4 p-6">
        <div>
          <div className="label">CSV file</div>
          <p className="mb-2 text-xs text-muted-foreground">Columns: BillDate, Series, NUMBER, Buyer, Product, Rate, Qty. Rows with the same Series and NUMBER are one bill. A blank BillDate means the same date as the row above. Extra columns are ignored.</p>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
          <button type="button" className="btn btn-secondary h-10 text-sm" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" /> {fileName || "Choose CSV file"}</button>
          {rows.length > 0 && <span className="ml-3 text-sm text-muted-foreground">{rows.length} rows read</span>}
        </div>

        {rows.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="ub-tax">Read Rate as</label>
              <select id="ub-tax" className="input" value={taxOption} onChange={(e) => { setTaxOption(e.target.value as ExternalTaxOption); setResult(null); }}>
                {OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ub-date">Date for rows with no date above them (optional)</label>
              <input id="ub-date" type="date" className="input" value={defaultDate} onChange={(e) => { setDefaultDate(e.target.value); setResult(null); }} />
            </div>
          </div>
        )}

        {rows.length > 0 && (
          <button type="button" className="btn btn-primary h-10 text-sm" disabled={busy !== null} onClick={() => void run(true)}>
            {busy === "check" && <Loader2 className="h-4 w-4 animate-spin" />} Check file
          </button>
        )}
      </div>

      {problems.length > 0 && (
        <Alert kind="error">
          <div className="font-semibold">Fix these in the file, then choose it again:</div>
          <ul className="mt-1 list-disc pl-5 text-sm">{problems.slice(0, 30).map((p, i) => <li key={i}>{p.row > 0 ? `Row ${p.row}: ` : ""}{p.error}</li>)}</ul>
          {problems.length > 30 && <div className="mt-1 text-sm">…and {problems.length - 30} more.</div>}
        </Alert>
      )}

      {unmatched.length > 0 && (
        <div className="card space-y-3 p-6">
          <h3 className="text-lg font-semibold">Match these products</h3>
          <p className="text-sm text-muted-foreground">These names are not in DSRMT. Pick the product for each; it is remembered for the next upload.</p>
          {unmatched.map((name) => (
            <div key={name} className="grid items-center gap-2 sm:grid-cols-2">
              <div className="text-sm font-medium">{name}</div>
              <select className="input" value={aliases[name] ?? ""} onChange={(e) => setAliases((a) => ({ ...a, [name]: e.target.value }))} aria-label={`Product for ${name}`}>
                <option value="">Choose product…</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          ))}
          <button type="button" className="btn btn-primary h-10 text-sm" disabled={busy !== null || unmatched.some((n) => !aliases[n])} onClick={() => void run(true)}>
            {busy === "check" && <Loader2 className="h-4 w-4 animate-spin" />} Check again
          </button>
        </div>
      )}

      {result && result.bills.length > 0 && (
        <div className="card space-y-3 p-6">
          <h3 className="text-lg font-semibold">{newBills.length} new bill{newBills.length === 1 ? "" : "s"}{result.skipped ? ` · ${result.skipped} already uploaded (skipped)` : ""}</h3>
          <div className="text-sm text-muted-foreground">
            Bill value {formatMoney(newBills.reduce((s, b) => s + b.total, 0))} · taxable {formatMoney(newBills.reduce((s, b) => s + b.taxable, 0))} · GST {formatMoney(newBills.reduce((s, b) => s + b.tax, 0))}
          </div>
          <div className="max-h-80 overflow-auto"><table className="w-full min-w-max text-xs">
            <thead><tr>{["Bill", "Date", "Buyer", "Lines", "Value", "Taxable", "GST", ""].map((h) => <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead>
            <tbody>{result.bills.slice(0, 200).map((b) => (
              <tr key={b.invoiceNumber} className={b.status === "exists" ? "opacity-50" : ""}>
                <td className="border-b border-border/50 px-2 py-1">{b.invoiceNumber}</td><td className="border-b border-border/50 px-2 py-1">{dmy(b.date)}</td>
                <td className="border-b border-border/50 px-2 py-1">{b.buyer}</td><td className="border-b border-border/50 px-2 py-1">{b.lines}</td>
                <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.total.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.taxable.toFixed(2)}</td>
                <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.tax.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1">{b.status === "exists" ? "Already uploaded" : ""}</td>
              </tr>))}</tbody>
          </table></div>
          {result.bills.length > 200 && <p className="text-xs text-muted-foreground">Showing the first 200 of {result.bills.length} bills.</p>}
          <button type="button" className="btn btn-primary h-10 text-sm" disabled={!ready || busy !== null} onClick={() => void run(false)}>
            {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />} Save {newBills.length} bill{newBills.length === 1 ? "" : "s"}
          </button>
        </div>
      )}

      <div className="card space-y-3 p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 className="text-lg font-semibold">Uploaded bills</h3>
          <div className="w-full sm:w-56"><label className="label" htmlFor="ub-month">Month</label><input id="ub-month" type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
        </div>
        {saved.length === 0 ? <p className="text-sm text-muted-foreground">Nothing uploaded for this month.</p> : (
          <div className="max-h-96 overflow-auto"><table className="w-full min-w-max text-xs">
            <thead><tr>{["Bill", "Date", "Buyer", "Lines", "Value", ""].map((h) => <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead>
            <tbody>{saved.map((b) => (
              <tr key={b.id}>
                <td className="border-b border-border/50 px-2 py-1">{b.invoiceNumber}</td><td className="border-b border-border/50 px-2 py-1">{dmy(b.date)}</td>
                <td className="border-b border-border/50 px-2 py-1">{b.buyer}</td><td className="border-b border-border/50 px-2 py-1">{b.lines}</td>
                <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.total.toFixed(2)}</td>
                <td className="border-b border-border/50 px-2 py-1"><button type="button" className="focus-ring text-muted-foreground hover:text-foreground" aria-label={`Remove ${b.invoiceNumber}`} onClick={() => void remove(b)}><Trash2 className="h-4 w-4" /></button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
