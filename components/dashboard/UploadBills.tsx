"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { Download, Loader2, Trash2, Upload } from "lucide-react";
import type { ExternalBillCsvRow, ExternalBillDTO, ExternalBillUploadResult, ProductDTO } from "@/lib/types";
import { formatMoney } from "@/lib/money";
import { ApiRequestError, api } from "./api-client";
import { Alert } from "./ui";
import { PageHead } from "./billing-ui";
import { readXlsxRows, serialToDmy } from "@/lib/xlsx-read";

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
function rowsFromMatrix(parsed: string[][]): ExternalBillCsvRow[] {
  if (parsed.length === 0) return [];
  const header = parsed[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const at = (k: keyof ExternalBillCsvRow, fallback: number) => { const i = header.findIndex((h) => HEADS[k].includes(h)); return i >= 0 ? i : fallback; };
  const idx = { date: at("date", 0), series: at("series", 1), number: at("number", 2), buyer: at("buyer", 3), product: at("product", 4), rate: at("rate", 5), qty: at("qty", 6) };
  return parsed.slice(1)
    .map((r) => ({
      // A date typed in Excel arrives as a serial number (e.g. 46361).
      date: (/^\d{5}(\.\d+)?$/.test(r[idx.date]?.trim() ?? "") ? serialToDmy(Math.floor(Number(r[idx.date]))) : r[idx.date]?.trim()) ?? "", series: r[idx.series]?.trim() ?? "", number: r[idx.number]?.trim() ?? "", buyer: r[idx.buyer]?.trim() ?? "",
      product: r[idx.product]?.trim() ?? "", rate: num(r[idx.rate] ?? ""), qty: num(r[idx.qty] ?? ""),
    }))
    // Blank spacer rows, and total rows with no product, are not bills.
    .filter((r) => r.product !== "" || r.series !== "" || r.number !== "");
}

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
  const [defaultDate, setDefaultDate] = useState("");
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ExternalBillUploadResult | null>(null);
  const [problems, setProblems] = useState<{ row: number; error: string }[]>([]);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [saved, setSaved] = useState<ExternalBillDTO[]>([]);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [total, setTotal] = useState(0);

  const loadSaved = () => api.listExternalBills(month).then((r) => setSaved(r.bills)).catch(() => setSaved([]));
  useEffect(() => { void loadSaved(); }, [month]);
  useEffect(() => { void api.listExternalBills("").then((r) => setTotal(r.bills.length)).catch(() => setTotal(0)); }, [saved]);
  const shown = saved.filter((b) => !q || `${b.invoiceNumber} ${b.buyer}`.toLowerCase().includes(q.toLowerCase()));

  async function onFile(f: File | undefined) {
    setResult(null); setProblems([]); setMsg(null); setAliases({});
    if (!f) return;
    setFileName(f.name);
    let parsed: ExternalBillCsvRow[];
    try {
      parsed = /\.xlsx$/i.test(f.name) ? rowsFromMatrix(await readXlsxRows(await f.arrayBuffer())) : rowsFromMatrix(parseCsv((await f.text()).replace(/^\uFEFF/, "")));
    } catch (e) {
      setRows([]); setMsg({ kind: "error", text: e instanceof Error ? e.message : "Could not read that file" }); return;
    }
    setRows(parsed);
    if (parsed.length === 0) setMsg({ kind: "error", text: "No rows found in that file." });
  }

  async function run(dryRun: boolean) {
    setBusy(dryRun ? "check" : "save"); setMsg(null); setProblems([]);
    try {
      const res = await api.uploadExternalBills({ rows, defaultDate: defaultDate || undefined, aliases, dryRun });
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
      <PageHead title="Upload bills" sub="For bills made elsewhere. All B2C on MRP GST as in Target: Rate × Qty is the taxable value, GST is worked on the MRP and added on top, and the total is rounded to the rupee. HSN, MRP and GST rate come from Products. They show only here and in the Tax reports; stock, balances and the rest of the app never see them." />
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}

      <div className="card space-y-4 p-6">
        <div>
          <div className="label">Excel or CSV file</div>
          <p className="mb-2 text-xs text-muted-foreground">Columns: BillDate, Series, NUMBER, Buyer, Product, Rate, Qty. Rows with the same Series and NUMBER are one bill. A blank BillDate means the same date as the row above. Extra columns are ignored. Download the Excel template (it has a Product dropdown fed by every DSRMT product name), fill it in and upload that same Excel file here. A CSV works too.</p>
          <input ref={fileRef} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
          <button type="button" className="btn btn-secondary h-10 text-sm" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" /> {fileName || "Choose Excel or CSV file"}</button>
          <button type="button" className="btn btn-secondary ml-2 h-10 text-sm" onClick={() => void api.downloadExternalBillsTemplate().catch((e) => setMsg({ kind: "error", text: e instanceof Error ? e.message : "Could not download" }))}><Download className="h-4 w-4" /> Download Excel template</button>
          {rows.length > 0 && <span className="ml-3 text-sm text-muted-foreground">{rows.length} rows read</span>}
        </div>

        {rows.length > 0 && (
          <div className="sm:w-80">
            <label className="label" htmlFor="ub-date">Date for rows with no date above them (optional)</label>
            <input id="ub-date" type="date" className="input" value={defaultDate} onChange={(e) => { setDefaultDate(e.target.value); setResult(null); }} />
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

      {result && result.warnings.length > 0 && (
        <Alert kind="warning">
          <ul className="list-disc pl-5 text-sm">{result.warnings.slice(0, 10).map((w, i) => <li key={i}>{w}</li>)}</ul>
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
            Bill total {formatMoney(newBills.reduce((s, b) => s + b.total, 0))} · taxable {formatMoney(newBills.reduce((s, b) => s + b.taxable, 0))} · GST {formatMoney(newBills.reduce((s, b) => s + b.tax, 0))}
          </div>
          <div className="max-h-80 overflow-auto"><table className="w-full min-w-max text-xs">
            <thead><tr>{["Bill", "Date", "Buyer", "Lines", "Taxable value", "GST", "Bill total", ""].map((h) => <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead>
            <tbody>{result.bills.slice(0, 200).map((b) => (
              <tr key={b.invoiceNumber} className={b.status === "exists" ? "opacity-50" : ""}>
                <td className="border-b border-border/50 px-2 py-1">{b.invoiceNumber}</td><td className="border-b border-border/50 px-2 py-1">{dmy(b.date)}</td>
                <td className="border-b border-border/50 px-2 py-1">{b.buyer}</td><td className="border-b border-border/50 px-2 py-1">{b.lines}</td>
                <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.taxable.toFixed(2)}</td>
                <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.tax.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1 font-semibold tabular-nums">{b.total.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1">{b.status === "exists" ? "Already uploaded" : ""}</td>
              </tr>))}</tbody>
          </table></div>
          {result.bills.length > 200 && <p className="text-xs text-muted-foreground">Showing the first 200 of {result.bills.length} bills.</p>}
          <button type="button" className="btn btn-primary h-10 text-sm" disabled={!ready || busy !== null} onClick={() => void run(false)}>
            {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />} Save {newBills.length} bill{newBills.length === 1 ? "" : "s"}
          </button>
        </div>
      )}

      <div className="card space-y-3 p-6">
        <h3 className="text-lg font-semibold">Uploaded bills</h3>
        <p className="text-sm text-muted-foreground">Every bill you have uploaded, so you can always check what went into the tax reports. Tap a bill to see its lines.</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-48"><label className="label" htmlFor="ub-month">Month</label><input id="ub-month" type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
          <button type="button" className="btn btn-secondary h-10 text-sm" onClick={() => setMonth("")}>All months</button>
          <button type="button" className="btn btn-secondary h-10 text-sm" disabled={total === 0} onClick={() => void api.downloadExternalBillsSummary(month).catch((e) => setMsg({ kind: "error", text: e instanceof Error ? e.message : "Could not download" }))}><Download className="h-4 w-4" /> Product-wise summary (Excel)</button>
          <div className="w-full sm:w-56"><label className="label" htmlFor="ub-q">Search bill no or buyer</label><input id="ub-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. MLB 10" /></div>
        </div>
        <div className="text-sm text-muted-foreground">{shown.length} bill{shown.length === 1 ? "" : "s"} shown · {formatMoney(shown.reduce((s, b) => s + b.total, 0))} · {total} uploaded in total</div>
        {shown.length === 0 ? <p className="text-sm text-muted-foreground">{total ? "No uploaded bill matches this month or search." : "Nothing uploaded yet."}</p> : (
          <div className="max-h-[32rem] overflow-auto"><table className="w-full min-w-max text-xs">
            <thead><tr>{["Bill", "Date", "Buyer", "Lines", "Taxable value", "GST", "Bill total", "Uploaded", ""].map((h) => <th key={h} className="border-b border-border px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead>
            <tbody>{shown.map((b) => (
              <Fragment key={b.id}>
                <tr className="cursor-pointer" onClick={() => setOpenId(openId === b.id ? null : b.id)}>
                  <td className="border-b border-border/50 px-2 py-1">{openId === b.id ? "▾" : "▸"} {b.invoiceNumber}</td><td className="border-b border-border/50 px-2 py-1">{dmy(b.date)}</td>
                  <td className="border-b border-border/50 px-2 py-1">{b.buyer}</td><td className="border-b border-border/50 px-2 py-1">{b.lines}</td>
                  <td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.taxable.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1 tabular-nums">{b.tax.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1 font-semibold tabular-nums">{b.total.toFixed(2)}</td><td className="border-b border-border/50 px-2 py-1">{dmy(b.uploadedOn)}</td>
                  <td className="border-b border-border/50 px-2 py-1"><button type="button" className="focus-ring text-muted-foreground hover:text-foreground" aria-label={`Remove ${b.invoiceNumber}`} onClick={(e) => { e.stopPropagation(); void remove(b); }}><Trash2 className="h-4 w-4" /></button></td>
                </tr>
                {openId === b.id && (
                  <tr><td colSpan={9} className="border-b border-border/50 bg-muted/30 px-2 py-2">
                    <table className="w-full min-w-max text-xs">
                      <thead><tr>{["Product", "HSN", "Qty", "Rate", "MRP", "GST %", "Taxable", "GST", "Line total"].map((h) => <th key={h} className="px-2 py-1 text-left font-semibold">{h}</th>)}</tr></thead>
                      <tbody>{b.items.map((l, i) => <tr key={i}><td className="px-2 py-1">{l.product}</td><td className="px-2 py-1">{l.hsn}</td><td className="px-2 py-1">{l.qty}</td><td className="px-2 py-1 tabular-nums">{l.rate.toFixed(2)}</td><td className="px-2 py-1 tabular-nums">{l.mrp?.toFixed(2) ?? ""}</td><td className="px-2 py-1">{l.gstRate}</td><td className="px-2 py-1 tabular-nums">{l.taxable.toFixed(2)}</td><td className="px-2 py-1 tabular-nums">{l.tax.toFixed(2)}</td><td className="px-2 py-1 tabular-nums">{l.gross.toFixed(2)}</td></tr>)}</tbody>
                    </table>
                    <div className="mt-1 text-[11px] text-muted-foreground">B2C · place of supply Karnataka (29) · MRP GST · upload {b.batchId}</div>
                  </td></tr>
                )}
              </Fragment>))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
