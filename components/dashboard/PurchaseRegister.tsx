"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import type { ProductDTO, PurchaseDTO, PurchaseUpdateInput } from "@/lib/types";
import { BILL_ALIASES } from "@/lib/bill-aliases";
import { formatMoney, round2 } from "@/lib/money";
import { UNIT_LABEL, isPieceItem, lastMrps, lastRates, perLabel, purchaseLine, ratePerBase, totalAtRate, type QtyUnit } from "@/lib/purchase";
import { ApiRequestError, api } from "./api-client";
import { Alert, EmptyState, Modal, PAGE_SIZE, Pagination, usePagination, Skeleton } from "./ui";
import { DateRangeFilter, type DateRange } from "./date-range";
import { Tiles } from "./billing-ui";
import { NEW_PRODUCT, NewProductFields, blankProduct, newProductPayload, newProductReady, type NewProductForm } from "./NewProductFields";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const dmy = (iso: string) => iso.split("-").reverse().join("-");
const MODE_LABEL = { MRP: "On MRP", INCLUSIVE: "Inclusive", EXCLUSIVE: "Exclusive" } as const;
const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
/** Pack size from the supplier item-code mapping, for products never inwarded with one yet. */
const ALIAS_PACK = new Map(Object.values(BILL_ALIASES).map((a) => [a.product.trim().toLowerCase(), a.sticksPerPack]));

/**
 * Purchase register, the Purchases tab of Inwarding: every supplier bill whose invoice date falls in the chosen range, with totals,
 * the lines of each bill, and Edit / Delete. Admin only (the API enforces it).
 */
export default function PurchaseRegister({ products, purchases, onSaved }: {
  products: ProductDTO[];
  /** Latest bills, newest first: their rates and MRPs fill in a product added or swapped while editing. */
  purchases: PurchaseDTO[];
  onSaved: () => Promise<void>;
}) {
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
    return t ? bills.filter((b) => `${b.entryNo} ${b.invoiceNo} ${b.supplierName} ${b.supplierGstin}`.toLowerCase().includes(t)) : bills;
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
    const head = ["Entry no", "Invoice date", "Invoice no", "Supplier", "GSTIN", "Price basis", "Product", "HSN", "GST %", "Qty", "Unit", "Packs/pcs", "Taxable", "GST", "Amount"];
    const lines = [head.map(csvCell).join(",")];
    for (const b of shown) for (const l of b.lines) {
      lines.push([b.entryNo, dmy(b.invoiceDate), b.invoiceNo, b.supplierName, b.supplierGstin, MODE_LABEL[b.priceMode], l.productName, l.hsnCode, l.gstRate, l.quantity, UNIT_LABEL[l.quantityUnit], l.packs, l.taxable, l.tax, l.amount].map(csvCell).join(","));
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
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <DateRangeFilter value={range} onChange={(r) => { setRange(r); setMessage(null); }} />
          <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
            <div className="w-full sm:w-56">
              <label className="label" htmlFor="pr-q">Search bill no, entry no or supplier</label>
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
          <Skeleton />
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
                    <span className="block font-mono-app text-xs font-semibold text-primary">{p.entryNo}</span>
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
        <EditBill bill={editing} products={products} purchases={purchases} onClose={() => setEditing(null)}
          onSaved={async () => {
            setMessage({ kind: "success", text: `Bill ${editing.invoiceNo} updated; stock adjusted by the difference` });
            setEditing(null);
            await Promise.all([load(), onSaved()]);
          }} />
      )}
    </div>
  );
}

/**
 * productId is NEW_PRODUCT while `fresh` (and hsn) describe a product not in the list yet. total null means untouched, so it
 * follows the quantity: at this bill's rate for a product already on the line, at the product's last bill's rate otherwise.
 */
interface LineForm { key: string; id?: string; productId: string; fresh: NewProductForm; hsn: string; sticksPerPack: string; quantity: string; unit: QtyUnit; total: string | null; gstRate: string; mrp: string }

let newLineNo = 0;
const blankLine = (): LineForm => ({ key: `new-${++newLineNo}`, productId: "", fresh: blankProduct, hsn: "", sticksPerPack: "", quantity: "", unit: "M", total: null, gstRate: "40", mrp: "" });

/** Edit dialog for one saved bill. Figures shown are worked out live with the same rules the server uses. */
function EditBill({ bill, products, purchases, onClose, onSaved }: { bill: PurchaseDTO; products: ProductDTO[]; purchases: PurchaseDTO[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [supplierName, setSupplierName] = useState(bill.supplierName);
  const [supplierGstin, setSupplierGstin] = useState(bill.supplierGstin);
  const [invoiceNo, setInvoiceNo] = useState(bill.invoiceNo);
  const [invoiceDate, setInvoiceDate] = useState(bill.invoiceDate);
  const [mode, setMode] = useState(bill.priceMode);
  const [lines, setLines] = useState<LineForm[]>(() => bill.lines.map((l) => ({
    key: l.id, id: l.id, productId: l.productId, fresh: blankProduct, hsn: "", sticksPerPack: String(l.sticksPerPack), quantity: String(l.quantity), unit: l.quantityUnit,
    total: null, gstRate: String(l.gstRate), mrp: l.mrp ? String(l.mrp) : "",
  })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (key: string, patch: Partial<LineForm>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const rates = useMemo(() => lastRates(purchases, mode), [purchases, mode]);
  const mrps = useMemo(() => lastMrps(purchases), [purchases]);

  /** A newly picked product brings its own pack size, GST rate, MRP and price; going back to the saved one restores them. */
  function pickProduct(line: LineForm, productId: string) {
    const saved = bill.lines.find((l) => l.id === line.id && l.productId === productId);
    const p = productById.get(productId);
    const piece = isPieceItem(p?.name ?? "");
    const key = p?.name.trim().toLowerCase() ?? "";
    set(line.key, {
      productId, fresh: blankProduct, hsn: "", total: null,
      sticksPerPack: String(saved?.sticksPerPack ?? p?.sticksPerPack ?? ALIAS_PACK.get(key) ?? ""),
      unit: saved?.quantityUnit ?? (piece ? "PCS" : line.unit === "PCS" ? "M" : line.unit),
      gstRate: String(saved?.gstRate ?? p?.gstRate ?? 40),
      mrp: String((saved ? saved.mrp : p?.mrp ?? mrps.get(key)) ?? ""),
    });
  }

  /** A new product's name decides whether it goes by the piece. */
  const setFresh = (l: LineForm, fresh: NewProductForm) =>
    set(l.key, { fresh, unit: isPieceItem(fresh.name) ? "PCS" : l.unit === "PCS" ? "M" : l.unit });
  const isNew = (l: LineForm) => l.productId === NEW_PRODUCT;
  // A new product always gives its MRP. It only sets this line's GST where the bill works GST on MRP.
  const plainExclusive = bill.lines.length > 0 && bill.lines.every((l) => !l.mrp);
  const lineMrp = (l: LineForm) =>
    mode === "INCLUSIVE" || (mode === "EXCLUSIVE" && isNew(l) && (plainExclusive || l.unit === "PCS")) ? null : Number(l.mrp) || null;

  /** Where an untouched price comes from: this bill's own line, else the product's last bill. */
  function rateOf(l: LineForm) {
    const saved = bill.lines.find((x) => x.id === l.id && x.productId === l.productId);
    const found = saved
      ? { rate: ratePerBase(saved), piece: saved.priceUnit === "PCS", from: null }
      : (() => {
          const name = productById.get(l.productId)?.name.trim().toLowerCase() ?? "";
          const last = rates.get(name);
          return last && { rate: last.rate, piece: isPieceItem(name), from: last.invoiceNo };
        })();
    // A rate per piece can't price a quantity in M, nor the other way round.
    return found && found.piece === (l.unit === "PCS") ? found : undefined;
  }
  function totalOf(l: LineForm) {
    if (l.total !== null) return l.total;
    const r = rateOf(l);
    const value = r ? totalAtRate(r.rate, Number(l.quantity), l.unit, l.unit === "PCS" ? 1 : Number(l.sticksPerPack)) : null;
    return value === null ? "" : String(value);
  }

  const figures = lines.map((l) => l.productId ? purchaseLine({
    mode, quantity: Number(l.quantity), unit: l.unit, sticksPerPack: l.unit === "PCS" ? 1 : Number(l.sticksPerPack), total: Number(totalOf(l)), gstRate: Number(l.gstRate), mrp: lineMrp(l),
  }) : null);
  const allOk = lines.length > 0 && figures.every(Boolean) && lines.every((l) => !isNew(l) || newProductReady(l.fresh, l.mrp, l.hsn));
  const amount = round2(figures.reduce((a, f) => a + (f?.amount ?? 0), 0));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const input: PurchaseUpdateInput = {
        supplierName, supplierGstin, invoiceNo, invoiceDate, priceMode: mode,
        knownLineIds: bill.lines.map((l) => l.id),
        lines: lines.map((l) => ({ id: l.id, ...(isNew(l) ? { newProduct: newProductPayload(l.fresh, l.mrp, l.hsn) } : { productId: l.productId }), sticksPerPack: l.unit === "PCS" ? undefined : Number(l.sticksPerPack), quantity: Number(l.quantity), unit: l.unit, total: Number(totalOf(l)), gstRate: Number(l.gstRate), ...((lineMrp(l) ?? 0) > 0 ? { mrp: lineMrp(l)! } : {}) })),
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
    <Modal open wide title={`Edit bill ${bill.invoiceNo} (${bill.entryNo})`} onClose={onClose}>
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

        <div className="space-y-3">
          {lines.map((l, i) => {
            const p = productById.get(l.productId);
            const name = isNew(l) ? l.fresh.name : p?.name ?? bill.lines.find((x) => x.id === l.id)?.productName ?? "";
            const label = name || `line ${i + 1}`;
            const field = (text: string, key: "quantity" | "total" | "gstRate" | "mrp" | "sticksPerPack" | "hsn") => (
              <label className="min-w-0">
                <span className="label">{text}</span>
                <input aria-label={`${text} of ${label}`} className="input py-1" inputMode="decimal" value={key === "total" ? totalOf(l) : l[key]} onChange={(e) => set(l.key, { [key]: e.target.value })} />
              </label>
            );
            return (
              <div key={l.key} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex items-center gap-2">
                  <span className="w-6 shrink-0 text-sm font-semibold tabular-nums text-muted-foreground">{i + 1}.</span>
                  <select aria-label={`Product on line ${i + 1}`} className="input min-w-0 flex-1 py-1" value={l.productId} onChange={(e) => pickProduct(l, e.target.value)}>
                    <option value="">Select product…</option>
                    {l.productId && !p && !isNew(l) && <option value={l.productId}>{name}</option>}
                    {products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    <option value={NEW_PRODUCT}>+ New product…</option>
                  </select>
                  <button type="button" className="rounded p-1.5 text-muted-foreground hover:bg-danger hover:text-danger-foreground" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label={`Remove ${label}`}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {isNew(l) && <NewProductFields value={l.fresh} onChange={(fresh) => setFresh(l, fresh)} />}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {field("Qty", "quantity")}
                  <label className="min-w-0">
                    <span className="label">Unit</span>
                    <select aria-label={`Unit of ${label}`} className="input py-1" value={l.unit} onChange={(e) => set(l.key, { unit: e.target.value as QtyUnit })}>
                      {(["M", "PACK", "PCS"] as const).map((u) => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}
                    </select>
                  </label>
                  {field("Price (total)", "total")}
                  {field("GST %", "gstRate")}
                  {(mode !== "INCLUSIVE" || isNew(l)) && field("MRP/pack", "mrp")}
                  {isNew(l) && field("HSN", "hsn")}
                  {l.productId && l.unit !== "PCS" && !p?.sticksPerPack && !bill.lines.some((x) => x.id === l.id && x.productId === l.productId) && field("Sticks per pack", "sticksPerPack")}
                </div>
                <p className="text-right text-sm tabular-nums">
                  {figures[i] ? <>{formatMoney(figures[i]!.amount)} <span className="text-xs text-muted-foreground">· {figures[i]!.packs} {l.unit === "PCS" ? "pcs" : "packs"}{l.total === null && rateOf(l)?.from ? ` · rate from bill ${rateOf(l)!.from}` : ""}</span></> : <span className="text-xs text-danger-foreground">fill in this line</span>}
                </p>
              </div>
            );
          })}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setLines((ls) => [...ls, blankLine()])}>
              <Plus className="h-4 w-4" /> Add product
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setLines((ls) => [...ls, { ...blankLine(), productId: NEW_PRODUCT }])}>
              <Plus className="h-4 w-4" /> New product
            </button>
          </div>
          <p className="text-right text-sm font-semibold tabular-nums">Bill total {formatMoney(amount)}</p>
        </div>
        <p className="text-xs text-muted-foreground">The total price follows the quantity until you type it. Stock moves by the change in packs of each product. Nothing changes until you save.</p>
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
