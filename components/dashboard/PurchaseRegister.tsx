"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Loader2, Pencil, Trash2 } from "lucide-react";
import type { PurchaseDTO, PurchaseUpdateInput } from "@/lib/types";
import { formatMoney, round2 } from "@/lib/money";
import { UNIT_LABEL, perLabel, purchaseLine, ratePerBase, totalAtRate, type QtyUnit } from "@/lib/purchase";
import { ApiRequestError, api } from "./api-client";
import { Alert, EmptyState, Modal, PAGE_SIZE, Pagination, usePagination } from "./ui";
import { DateRangeFilter, type DateRange } from "./date-range";
import { PageHead, Tiles } from "./billing-ui";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const dmy = (iso: string) => iso.split("-").reverse().join("-");
const MODE_LABEL = { MRP: "On MRP", INCLUSIVE: "Inclusive", EXCLUSIVE: "Exclusive" } as const;
const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

/**
 * Purchase register: every supplier bill whose invoice date falls in the chosen range, with totals,
 * the lines of each bill, and Edit / Delete. Admin only (the API enforces it).
 */
export default function PurchaseRegister({ onSaved }: { onSaved: () => Promise<void> }) {
  const [range, setRange] = useState<DateRange>(() => ({ from: `${today().slice(0, 7)}-01T00:00:00.000+05:30`, to: `${today()}T23:59:59.999+05:30` }));
  const [bills, setBills] = useState<PurchaseDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<PurchaseDTO | null>(null);
  const [q, setQ] = useState("");

  const from = range.from?.slice(0, 10) ?? "";
  const to = range.to?.slice(0, 10) ?? "";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // With no range at all the server would return only the latest 100, so "all time" asks from the beginning.
      setBills(await api.purchasesInRange(from || "2000-01-01", to || today()));
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Failed to load purchase bills" });
    } finally {
      setLoading(false);
    }
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? bills.filter((b) => `${b.invoiceNo} ${b.supplierName} ${b.supplierGstin}`.toLowerCase().includes(t)) : bills;
  }, [bills, q]);
  const totals = useMemo(() => ({
    taxable: round2(shown.reduce((a, b) => a + b.taxable, 0)),
    tax: round2(shown.reduce((a, b) => a + b.tax, 0)),
    amount: round2(shown.reduce((a, b) => a + b.amount, 0)),
  }), [shown]);
  const page = usePagination(shown);

  async function remove(p: PurchaseDTO) {
    if (!window.confirm(`Delete bill ${p.invoiceNo} from ${p.supplierName}? Its packs are taken back out of stock. This can't be undone.`)) return;
    try {
      await api.deletePurchase(p.id);
      setMessage({ kind: "success", text: `Bill ${p.invoiceNo} deleted and its stock taken back out` });
      await Promise.all([load(), onSaved()]);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not delete the bill" });
    }
  }

  function download() {
    const head = ["Invoice date", "Invoice no", "Supplier", "GSTIN", "Price basis", "Product", "HSN", "GST %", "Qty", "Unit", "Packs/pcs", "Taxable", "GST", "Amount"];
    const lines = [head.map(csvCell).join(",")];
    for (const b of shown) for (const l of b.lines) {
      lines.push([dmy(b.invoiceDate), b.invoiceNo, b.supplierName, b.supplierGstin, MODE_LABEL[b.priceMode], l.productName, l.hsnCode, l.gstRate, l.quantity, UNIT_LABEL[l.quantityUnit], l.packs, l.taxable, l.tax, l.amount].map(csvCell).join(","));
    }
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `purchase-register-${from || "all"}-to-${to || "all"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <PageHead title="Purchase register" sub="Every supplier bill by invoice date. Open a bill to see its lines, edit it, or delete it." />
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <DateRangeFilter value={range} onChange={(r) => { setRange(r); setMessage(null); }} />
          <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
            <div className="w-full sm:w-56">
              <label className="label" htmlFor="pr-q">Search bill no or supplier</label>
              <input id="pr-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. 503045" />
            </div>
            <button type="button" className="btn btn-secondary" onClick={download} disabled={shown.length === 0}>
              <Download className="h-4 w-4" /> CSV
            </button>
          </div>
        </div>
        <Tiles items={[
          { label: "Bills", value: shown.length },
          { label: "Taxable", value: formatMoney(totals.taxable) },
          { label: "GST", value: formatMoney(totals.tax) },
          { label: "Total", value: formatMoney(totals.amount), accent: true },
        ]} />
      </div>

      <div className="card">
        {loading ? (
          <div className="flex items-center gap-2 px-5 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
        ) : shown.length === 0 ? (
          <EmptyState>No purchase bills in this range.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {page.pageItems.map((p, i) => (
              <li key={p.id} className="flex items-start justify-between gap-3 px-5 py-2.5 text-sm">
                <span className="w-7 shrink-0 tabular-nums text-muted-foreground">{(page.page - 1) * PAGE_SIZE + i + 1}.</span>
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer">
                    <span className="font-medium">{p.invoiceNo} · {p.supplierName}</span>
                    <span className="block text-xs text-muted-foreground">
                      {dmy(p.invoiceDate)} · {MODE_LABEL[p.priceMode]} · Taxable {formatMoney(p.taxable)} · GST {formatMoney(p.tax)} · Total {formatMoney(p.amount)}
                    </span>
                  </summary>
                  <p className="mt-1 text-xs text-muted-foreground">GSTIN {p.supplierGstin}</p>
                  <ol className="mt-1 list-inside list-decimal text-xs text-muted-foreground">
                    {p.lines.map((l) => (
                      <li key={l.id}>{l.productName}: {l.quantity} {UNIT_LABEL[l.quantityUnit]} = {l.packs} {l.quantityUnit === "PCS" ? "pcs" : "packs"} · GST {l.gstRate}% · {formatMoney(l.amount)} (@ {formatMoney(l.price)}/{perLabel(l.priceUnit)})</li>
                    ))}
                  </ol>
                </details>
                <div className="flex shrink-0 gap-1">
                  <button type="button" className="rounded p-1.5 text-muted-foreground hover:bg-secondary" onClick={() => { setMessage(null); setEditing(p); }} aria-label={`Edit bill ${p.invoiceNo}`}>
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button type="button" className="rounded p-1.5 text-muted-foreground hover:bg-danger hover:text-danger-foreground" onClick={() => void remove(p)} aria-label={`Delete bill ${p.invoiceNo}`}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pagination page={page.page} totalPages={page.totalPages} totalItems={page.totalItems} pageSize={PAGE_SIZE} onPageChange={page.setPage} />
      </div>

      {editing && (
        <EditBill bill={editing} onClose={() => setEditing(null)}
          onSaved={async () => {
            setMessage({ kind: "success", text: `Bill ${editing.invoiceNo} updated; stock adjusted by the difference` });
            setEditing(null);
            await Promise.all([load(), onSaved()]);
          }} />
      )}
    </div>
  );
}

interface LineForm { id: string; productName: string; sticksPerPack: number; quantity: string; unit: QtyUnit; total: string; gstRate: string; mrp: string }

/** Edit dialog for one saved bill. Figures shown are worked out live with the same rules the server uses. */
function EditBill({ bill, onClose, onSaved }: { bill: PurchaseDTO; onClose: () => void; onSaved: () => Promise<void> }) {
  const [supplierName, setSupplierName] = useState(bill.supplierName);
  const [supplierGstin, setSupplierGstin] = useState(bill.supplierGstin);
  const [invoiceNo, setInvoiceNo] = useState(bill.invoiceNo);
  const [invoiceDate, setInvoiceDate] = useState(bill.invoiceDate);
  const [mode, setMode] = useState(bill.priceMode);
  const [lines, setLines] = useState<LineForm[]>(() => bill.lines.map((l) => ({
    id: l.id, productName: l.productName, sticksPerPack: l.sticksPerPack, quantity: String(l.quantity), unit: l.quantityUnit,
    total: String(totalAtRate(ratePerBase(l), l.quantity, l.quantityUnit, l.sticksPerPack) ?? ""), gstRate: String(l.gstRate), mrp: l.mrp ? String(l.mrp) : "",
  })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (id: string, patch: Partial<LineForm>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const figures = lines.map((l) => purchaseLine({
    mode, quantity: Number(l.quantity), unit: l.unit, sticksPerPack: l.sticksPerPack, total: Number(l.total), gstRate: Number(l.gstRate), mrp: mode === "INCLUSIVE" ? null : Number(l.mrp) || null,
  }));
  const allOk = figures.every(Boolean);
  const amount = round2(figures.reduce((a, f) => a + (f?.amount ?? 0), 0));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const input: PurchaseUpdateInput = {
        supplierName, supplierGstin, invoiceNo, invoiceDate, priceMode: mode,
        lines: lines.map((l) => ({ id: l.id, quantity: Number(l.quantity), unit: l.unit, total: Number(l.total), gstRate: Number(l.gstRate), ...(mode !== "INCLUSIVE" && Number(l.mrp) > 0 ? { mrp: Number(l.mrp) } : {}) })),
      };
      await api.updatePurchase(bill.id, input);
      await onSaved();
    } catch (err) {
      const rows = err instanceof ApiRequestError ? (err.details as { errors?: { error: string }[] } | undefined)?.errors : undefined;
      setError(rows?.length ? rows.map((r) => r.error).join(" · ") : err instanceof Error ? err.message : "Could not save the bill");
      setSaving(false);
    }
  }

  return (
    <Modal open wide title={`Edit bill ${bill.invoiceNo}`} onClose={onClose}>
      <div className="space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="eb-sn">Supplier</label><input id="eb-sn" className="input" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} /></div>
          <div><label className="label" htmlFor="eb-sg">Supplier GSTIN</label><input id="eb-sg" className="input uppercase" value={supplierGstin} onChange={(e) => setSupplierGstin(e.target.value)} /></div>
          <div><label className="label" htmlFor="eb-no">Invoice no</label><input id="eb-no" className="input uppercase" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} /></div>
          <div><label className="label" htmlFor="eb-dt">Invoice date</label><input id="eb-dt" type="date" max={today()} className="input" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></div>
          <div>
            <label className="label" htmlFor="eb-pm">Price basis</label>
            <select id="eb-pm" className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="MRP">On MRP (GST worked on MRP)</option>
              <option value="INCLUSIVE">Inclusive of GST</option>
              <option value="EXCLUSIVE">Exclusive of GST</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="py-1 pr-2">Product</th><th className="pr-2">Qty</th><th className="pr-2">Unit</th><th className="pr-2">Price (total)</th><th className="pr-2">GST %</th>{mode !== "INCLUSIVE" && <th className="pr-2">MRP/pack</th>}<th className="text-right">Amount</th></tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id} className="align-top">
                  <td className="py-1 pr-2 font-medium">{l.productName}</td>
                  <td className="pr-2"><input aria-label={`Quantity of ${l.productName}`} className="input w-20" inputMode="decimal" value={l.quantity} onChange={(e) => set(l.id, { quantity: e.target.value })} /></td>
                  <td className="pr-2">
                    <select aria-label={`Unit of ${l.productName}`} className="input w-24" value={l.unit} onChange={(e) => set(l.id, { unit: e.target.value as QtyUnit })}>
                      {(["M", "PACK", "PCS"] as const).map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}
                    </select>
                  </td>
                  <td className="pr-2"><input aria-label={`Price of ${l.productName}`} className="input w-28" inputMode="decimal" value={l.total} onChange={(e) => set(l.id, { total: e.target.value })} /></td>
                  <td className="pr-2"><input aria-label={`GST rate of ${l.productName}`} className="input w-16" inputMode="decimal" value={l.gstRate} onChange={(e) => set(l.id, { gstRate: e.target.value })} /></td>
                  {mode !== "INCLUSIVE" && <td className="pr-2"><input aria-label={`MRP of ${l.productName}`} className="input w-20" inputMode="decimal" value={l.mrp} onChange={(e) => set(l.id, { mrp: e.target.value })} /></td>}
                  <td className="py-1 text-right tabular-nums">
                    {figures[i] ? <>{formatMoney(figures[i]!.amount)}<span className="block text-[11px] text-muted-foreground">{figures[i]!.packs} {l.unit === "PCS" ? "pcs" : "packs"}</span></> : <span className="text-xs text-danger-foreground">check figures</span>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={mode === "INCLUSIVE" ? 5 : 6} className="pt-2 text-right text-xs text-muted-foreground">Bill total</td><td className="pt-2 text-right font-semibold tabular-nums">{formatMoney(amount)}</td></tr></tfoot>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">Stock moves by the change in packs on each line. To change a product, or add or remove a line, delete the bill and enter it again.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving || !allOk || !supplierName.trim() || !invoiceNo.trim()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save changes
          </button>
        </div>
      </div>
    </Modal>
  );
}
