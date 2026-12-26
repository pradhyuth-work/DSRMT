"use client";

import { useMemo, useRef, useState } from "react";
import { FileScan, Loader2, Plus, Trash2, Upload } from "lucide-react";
import type { BulkReceiveRow, BulkReceiveResultRow, ProductDTO, PurchaseDTO, SupplierDTO } from "@/lib/types";
import { formatMoney, round2 } from "@/lib/money";
import { convertQty, isPieceItem, purchaseLine, ratePerBase, totalAtRate, type QtyUnit } from "@/lib/purchase";
import { BILL_ALIASES } from "@/lib/bill-aliases";
import type { TaxMode } from "@/lib/gst";
import { ApiRequestError, api } from "./api-client";
import { Alert } from "./ui";
import { Combobox } from "./Combobox";
import { NEW_PRODUCT, NewProductFields, blankProduct, newProductPayload, newProductReady, type NewProductForm } from "./NewProductFields";
import { parseBill } from "@/lib/bill-parse";

/**
 * Blank pack size, HSN, GST rate and MRP mean "use the product's saved value". price is the total
 * for the quantity; null means untouched, so it follows the last bill's rate.
 */
interface GridRow {
  key: number;
  name: string;
  /** Filled in when the row is a product that isn't in the list yet. */
  fresh: NewProductForm | null;
  quantity: string;
  unit: QtyUnit;
  price: string | null;
  sticksPerPack: string;
  hsnCode: string;
  gstRate: string;
  mrp: string;
}

let nextKey = 1;
const emptyRow = (patch: Partial<GridRow> = {}): GridRow => ({
  key: nextKey++, name: "", fresh: null, quantity: "", unit: "M", price: null, sticksPerPack: "", hsnCode: "", gstRate: "", mrp: "", ...patch,
});

/** EXCLUSIVE_MRP is saved as EXCLUSIVE with an MRP on each line. */
type BillMode = TaxMode | "EXCLUSIVE_MRP";

const PRICE_MODES: { value: BillMode; label: string }[] = [
  { value: "EXCLUSIVE_MRP", label: "Before GST, GST worked on MRP (cigarette bills)" },
  { value: "EXCLUSIVE", label: "Before GST (GST added on top)" },
  { value: "INCLUSIVE", label: "Includes GST" },
  { value: "MRP", label: "Includes GST, tax worked on MRP" },
];

/** Pack size from the supplier item-code mapping, for products never inwarded with one yet. */
const ALIAS_PACK = new Map(Object.values(BILL_ALIASES).map((a) => [a.product.trim().toLowerCase(), a.sticksPerPack]));

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Sentinel supplier-picker value meaning "type a brand-new supplier instead of picking one". */
const NEW_SUPPLIER = "__new__";

export default function BulkReceiveModal({
  products,
  onDone,
  purchases = [],
  suppliers = [],
}: {
  products: ProductDTO[];
  onDone: (message: string) => Promise<void>;
  /** Bills already entered: warns when a bill number repeats. */
  purchases?: PurchaseDTO[];
  /** The supplier master — picked from instead of re-typing name and GSTIN every bill. */
  suppliers?: SupplierDTO[];
}) {
  /** Case-insensitive lookup so a scanned name still maps onto the dropdown's exact product name. */
  const productByName = useMemo(() => new Map(products.map((p) => [p.name.trim().toLowerCase(), p])), [products]);
  const sortedSuppliers = useMemo(() => [...suppliers].sort((a, b) => a.name.localeCompare(b.name)), [suppliers]);
  const supplierById = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers]);
  const [rows, setRows] = useState<GridRow[]>([emptyRow()]);
  // "" = nothing picked yet (defaults, once suppliers/purchases load, to whichever supplier
  // the last bill used); NEW_SUPPLIER reveals the name/GSTIN inputs below for a fresh one.
  const [supplierSel, setSupplierSel] = useState("");
  const [newSupplierName, setNewSupplierName] = useState("");
  const [newSupplierGstin, setNewSupplierGstin] = useState("");
  if (!supplierSel && suppliers.length > 0 && purchases.length > 0) {
    const lastUsed = suppliers.find((s) => s.gstin === purchases[0].supplierGstin);
    if (lastUsed) setSupplierSel(lastUsed.id);
  }
  const supplier =
    supplierSel === NEW_SUPPLIER
      ? { name: newSupplierName, gstin: newSupplierGstin }
      : supplierById.get(supplierSel) ?? { name: "", gstin: "" };
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [pickedMode, setPriceMode] = useState<BillMode | null>(null);
  // Until picked, follow the last bill, so its rates can prefill this one.
  const last = purchases[0];
  const billMode: BillMode =
    pickedMode ?? (!last || (last.priceMode === "EXCLUSIVE" && last.lines.some((l) => l.mrp)) ? "EXCLUSIVE_MRP" : last.priceMode);
  const priceMode: TaxMode = billMode === "EXCLUSIVE_MRP" ? "EXCLUSIVE" : billMode;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Map<number, string>>(new Map());
  const [summary, setSummary] = useState<BulkReceiveResultRow[] | null>(null);
  const billInput = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState("");
  const [scanNotes, setScanNotes] = useState<string[]>([]);

  /** Each product's most recent rate, from bills priced the same way (before GST, or including it). */
  const lastRates = useMemo(() => {
    const rates = new Map<string, { rate: number; invoiceNo: string }>();
    // purchases come newest first, so the first one seen wins.
    for (const p of purchases) {
      if ((p.priceMode === "EXCLUSIVE") !== (priceMode === "EXCLUSIVE")) continue;
      for (const l of p.lines) {
        const key = l.productName.trim().toLowerCase();
        if (!rates.has(key) && (l.priceUnit === "PCS") === isPieceItem(l.productName)) rates.set(key, { rate: ratePerBase(l), invoiceNo: p.invoiceNo });
      }
    }
    return rates;
  }, [purchases, priceMode]);

  /** Each product's MRP on its latest bill, for products with none saved. */
  const lastMrps = useMemo(() => {
    const mrps = new Map<string, number>();
    for (const p of purchases) {
      for (const l of p.lines) {
        const key = l.productName.trim().toLowerCase();
        if (l.mrp && !mrps.has(key)) mrps.set(key, l.mrp);
      }
    }
    return mrps;
  }, [purchases]);

  const typedNo = invoiceNo.trim().toUpperCase();
  const duplicate = typedNo
    ? purchases.find((p) => p.invoiceNo === typedNo && p.supplierGstin === supplier.gstin.trim().toUpperCase())
    : undefined;

  /** Reads a bill on this device and fills the grid below for review. Nothing is posted until Submit. */
  async function scanBill(picked: File) {
    setScanning(true);
    setScanStatus("Getting ready…");
    setError(null);
    setScanNotes([]);
    try {
      const { readBillText } = await import("@/lib/bill-scan");
      const { text, confidence } = await readBillText(picked, (status, p) =>
        setScanStatus(
          status === "recognizing text"
            ? `Reading the bill… ${Math.round(p * 100)}%`
            : status === "orienting"
              ? "Checking the photo's direction…"
              : "Loading the reader… the first time takes a moment.",
        ),
      );
      // Codes saved with products added here come on top of the built-in list.
      const saved = Object.fromEntries((await api.gpiCodes().catch(() => [])).flatMap((c) => (c.sticksPerPack ? [[c.code, { product: c.product, sticksPerPack: c.sticksPerPack }]] : [])));
      const result = parseBill(text, products.map((p) => p.name), { ...BILL_ALIASES, ...saved });
      if (confidence !== null && confidence < 70) {
        result.warnings.unshift(
          "This photo is hard to read (small, blurry or too dense), so quantities may be wrong or missing. A PDF of the bill, or a closer straight-on photo, reads much better.",
        );
      }
      if (result.lines.length === 0) {
        setScanNotes(result.warnings);
        return;
      }
      const notes = [...result.warnings];
      const filled: GridRow[] = result.lines.map((l) => {
        const row = emptyRow({
          name: l.productName ?? "",
          fresh: l.productName ? null : { ...blankProduct, name: l.newName ?? (l.gpiCode ? "" : l.billText), gpiCode: l.gpiCode ?? "" },
          quantity: l.gpiCode && l.milles === undefined ? "" : String(l.milles ?? l.quantity),
          unit: l.milles === undefined && !l.gpiCode ? "PACK" : "M",
          sticksPerPack: l.sticksPerPack ? String(l.sticksPerPack) : "",
          hsnCode: l.hsn ?? "",
        });
        if (!l.productName) {
          if (!l.gpiCode) notes.push(`"${l.billText}" didn't match an existing product — pick the right product in its row, or fill in its details to add it as new.`);
        } else if (l.note) notes.push(`${l.productName}: ${l.note}`);
        return row;
      });
      setRows(filled);
      if (result.invoiceNumber) setInvoiceNo(result.invoiceNumber);
      if (result.invoiceDate) setInvoiceDate(result.invoiceDate.split("-").reverse().join("-"));
      notes.push("Scanned text can have mistakes — compare every product and quantity with the bill. Prices are not read: each row shows the last price where there is one, so check it or type it.");
      setScanNotes(notes);
      setSummary(null);
      setRowErrors(new Map());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read the bill");
    } finally {
      setScanning(false);
      setScanStatus("");
    }
  }

  const update = (key: number, patch: Partial<GridRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** A row for a product that isn't in the list, in place of the last row if that is still empty. */
  const addNewProduct = () =>
    setRows((prev) => {
      const last = prev[prev.length - 1];
      const empty = last && !last.name && !last.fresh && !last.quantity.trim();
      return [...(empty ? prev.slice(0, -1) : prev), emptyRow({ fresh: blankProduct })];
    });

  /** The row with the product's saved values filled into whatever was left blank. */
  function resolve(r: GridRow) {
    const name = r.fresh ? r.fresh.name : r.name;
    const p = r.fresh ? undefined : productByName.get(name.trim().toLowerCase());
    const sticks = r.sticksPerPack || String(p?.sticksPerPack ?? ALIAS_PACK.get(name.trim().toLowerCase()) ?? "");
    const hsn = r.hsnCode || (p?.hsnCode ?? "");
    const rate = r.gstRate || String(p?.gstRate ?? 40);
    const mrp = r.mrp || String(p?.mrp ?? lastMrps.get(name.trim().toLowerCase()) ?? "");
    const quantity = Number(r.quantity);
    // Piece items (Imli, Lemon) are always in pcs; everything else in M or packs.
    const piece = isPieceItem(name);
    const unit: QtyUnit = piece ? "PCS" : r.unit;
    const stickCount = piece ? 1 : Number(sticks);
    const packs = quantity > 0 && stickCount >= 1 ? convertQty(quantity, unit, stickCount).packs : null;
    const last = lastRates.get(name.trim().toLowerCase());
    const suggested = last ? totalAtRate(last.rate, quantity, unit, stickCount) : null;
    const price = r.price ?? (suggested === null ? "" : String(suggested));
    // Piece items are taxed on their price even on a cigarette bill.
    const needsMrp = billMode === "MRP" || (billMode === "EXCLUSIVE_MRP" && !piece);
    const figures = needsMrp && !(Number(mrp) > 0) ? null : purchaseLine({
      mode: priceMode, quantity, unit, sticksPerPack: stickCount, total: Number(price), gstRate: Number(rate), mrp: needsMrp ? Number(mrp) : null,
    });
    return { name: name.trim(), piece, unit, needsMrp, last, price, stickCount, sticks, hsn, rate, mrp, packs, figures };
  }

  const filledRows = rows.filter((r) => r.name.trim() || r.fresh || r.quantity.trim() || r.price?.trim());
  const resolved = filledRows.map((r) => resolve(r));
  const ready =
    filledRows.length > 0 &&
    filledRows.every((r, i) => resolved[i].name && resolved[i].figures && /^\d{4,8}$/.test(resolved[i].hsn.trim()) && (!r.fresh || newProductReady(r.fresh, resolved[i].mrp, resolved[i].hsn)));
  const headerReady = supplier.name.trim() && supplier.gstin.trim().length === 15 && typedNo && invoiceDate && !duplicate;
  const total = (pick: (f: { taxable: number; tax: number; amount: number }) => number) =>
    round2(resolved.reduce((sum, x) => sum + (x.figures ? pick(x.figures) : 0), 0));

  async function submit() {
    setSubmitting(true);
    setError(null);
    setRowErrors(new Map());
    setSummary(null);
    try {
      const payloadRows: BulkReceiveRow[] = filledRows.map((r, i) => ({
        name: resolved[i].name,
        newProduct: r.fresh ? newProductPayload(r.fresh, resolved[i].mrp, resolved[i].hsn) : undefined,
        quantity: Number(r.quantity),
        unit: resolved[i].unit,
        total: Number(resolved[i].price),
        sticksPerPack: resolved[i].stickCount,
        hsnCode: resolved[i].hsn.trim(),
        gstRate: Number(resolved[i].rate),
        mrp: resolved[i].needsMrp ? Number(resolved[i].mrp) : undefined,
      }));
      const { results, entryNo } = await api.bulkReceive({
        supplierName: supplier.name.trim(), supplierGstin: supplier.gstin.trim(), invoiceNo: typedNo, invoiceDate, priceMode, rows: payloadRows,
      });
      // Clear the bill so a second tap can't post it again.
      setRows([emptyRow()]);
      setInvoiceNo("");
      setInvoiceDate("");
      setScanNotes([]);
      setSummary(results);
      await onDone(
        `Bill ${typedNo} recorded, entry ${entryNo}: ${results.filter((r) => r.action === "RESTOCK").length} restocked, ${results.filter((r) => r.action === "CREATE").length} created`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      const errors = (err instanceof ApiRequestError ? err.details : undefined) as
        | { errors?: { row: number; error: string }[] }
        | undefined;
      // Server row numbers count the filled rows only; keep them by row key.
      if (errors?.errors) setRowErrors(new Map(errors.errors.map((e) => [filledRows[e.row - 1]?.key ?? 0, e.error])));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" className="btn btn-primary" disabled={scanning} onClick={() => billInput.current?.click()}>
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileScan className="h-4 w-4" />}
          {scanning ? scanStatus : "Upload bill (PDF / photo)"}
        </button>
        <input
          ref={billInput}
          type="file"
          accept="application/pdf,image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void scanBill(file);
            e.target.value = "";
          }}
        />
      </div>

      {scanNotes.length > 0 && (
        <Alert kind="warning">
          <p className="font-semibold">Check before posting — read from the bill:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 font-normal">
            {scanNotes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="sup-picker">Supplier</label>
          <Combobox
            id="sup-picker"
            value={supplierSel}
            onChange={setSupplierSel}
            placeholder="Select supplier…"
            options={[
              ...sortedSuppliers.map((s) => ({ value: s.id, label: s.name, description: s.gstin })),
              { value: NEW_SUPPLIER, label: "+ New supplier…" },
            ]}
          />
          {supplierSel === NEW_SUPPLIER && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <input
                className="input"
                maxLength={120}
                placeholder="Supplier name"
                aria-label="New supplier name"
                value={newSupplierName}
                onChange={(e) => setNewSupplierName(e.target.value)}
              />
              <input
                className="input uppercase"
                maxLength={15}
                placeholder="Supplier GSTIN"
                aria-label="New supplier GSTIN"
                value={newSupplierGstin}
                onChange={(e) => setNewSupplierGstin(e.target.value.toUpperCase())}
              />
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="sup-inv">Supplier invoice number</label>
          <input id="sup-inv" className="input uppercase" maxLength={40} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="sup-date">Invoice date</label>
          <input id="sup-date" type="date" className="input" max={today()} value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="price-mode">Prices on this bill</label>
          <select id="price-mode" className="input" value={billMode} onChange={(e) => setPriceMode(e.target.value as BillMode)}>
            {PRICE_MODES.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>
      {duplicate && <Alert kind="warning">Bill {duplicate.invoiceNo} from this supplier is already inwarded as {duplicate.entryNo}.</Alert>}

      <p className="text-xs text-muted-foreground">
        Choose whether each quantity is in <b>M</b> (1,000 sticks) or <b>packs</b>. Price is the <b>total for that quantity</b>; it fills in from the product&apos;s last bill and you can change it. Imli and Lemon are in <b>pcs</b>.
        For a product that isn't in Inventory yet, use <b>New product</b> and give its GPI code, HSN, MRP and selling price; it is added when you save the bill.
      </p>

      <div className="space-y-3">
        {rows.map((r, i) => {
          const x = resolve(r);
          const field = (label: string, value: string, key: keyof GridRow, mode: "decimal" | "numeric" = "decimal") => (
            <label className="min-w-0">
              <span className="label">{label}</span>
              <input className="input py-1" inputMode={mode} value={value} onChange={(e) => update(r.key, { [key]: e.target.value })} />
            </label>
          );
          return (
            <div key={r.key} className={`space-y-2 rounded-lg border p-3 ${rowErrors.has(r.key) ? "border-danger-foreground bg-danger" : "border-border"}`}>
              <div className="flex items-start gap-2">
                <span className="w-6 shrink-0 pt-1.5 text-sm font-semibold tabular-nums text-muted-foreground">{i + 1}.</span>
                <div className="min-w-0 flex-1">
                  <select
                    className="input py-1"
                    aria-label="Product"
                    value={r.fresh ? NEW_PRODUCT : (productByName.get(r.name.trim().toLowerCase())?.name ?? "")}
                    onChange={(e) => {
                      const v = e.target.value;
                      // A different product brings its own pack size, HSN, rate and MRP.
                      update(r.key, { name: v === NEW_PRODUCT ? "" : v, fresh: v === NEW_PRODUCT ? blankProduct : null, sticksPerPack: "", hsnCode: "", gstRate: "", mrp: "", price: null });
                    }}
                  >
                    <option value="">Select product…</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.name}>{p.name}</option>
                    ))}
                    <option value={NEW_PRODUCT}>+ New product…</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="rounded p-1.5 text-muted-foreground hover:bg-danger hover:text-danger-foreground disabled:opacity-30"
                  disabled={rows.length === 1}
                  onClick={() => setRows((prev) => prev.filter((y) => y.key !== r.key))}
                  aria-label="Remove row"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {r.fresh && <NewProductFields value={r.fresh} onChange={(fresh) => update(r.key, { fresh })} />}
              {/* Quantity (with its unit in a fixed-width column) and the total price share one line; the rest sit below. */}
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="min-w-0">
                  <span className="label">Quantity</span>
                  <div className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2">
                    <input className="input min-w-0 py-1" inputMode="decimal" aria-label="Quantity" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} />
                    <select className="input min-w-0 py-1" aria-label="Quantity unit" value={x.unit} disabled={x.piece} onChange={(e) => update(r.key, { unit: e.target.value as QtyUnit })}>
                      {x.piece ? <option value="PCS">Pcs</option> : <><option value="M">M</option><option value="PACK">Packs</option></>}
                    </select>
                  </div>
                </div>
                <label className="block min-w-0">
                  <span className="label">Total price</span>
                  <input className="input w-full py-1" inputMode="decimal" value={x.price} onChange={(e) => update(r.key, { price: e.target.value })} />
                </label>
              </div>
              <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3">
                {!x.piece && field("Sticks per pack", x.sticks, "sticksPerPack", "numeric")}
                {field("HSN", x.hsn, "hsnCode", "numeric")}
                {field("GST %", x.rate, "gstRate")}
                {(x.needsMrp || r.fresh) && field(x.piece ? "MRP per pc" : "MRP per pack", x.mrp, "mrp")}
              </div>
              <p className="text-xs text-muted-foreground">
                {x.figures
                  ? `${formatMoney(x.figures.rate)} per ${x.piece ? "pc" : "M"}${r.price === null && x.last ? ` (from bill ${x.last.invoiceNo})` : ""} · ${x.figures.packs} ${x.piece ? "pcs" : "packs"} · ${billMode === "EXCLUSIVE_MRP" && x.needsMrp ? "GST value on MRP" : "Taxable"} ${formatMoney(x.figures.taxable)} · GST ${formatMoney(x.figures.tax)} · Amount ${formatMoney(x.figures.amount)}`
                  : x.needsMrp && r.quantity && x.price && !(Number(x.mrp) > 0)
                    ? `Enter the MRP per ${x.piece ? "piece" : "pack"} to work out the GST.`
                    : r.quantity && x.stickCount >= 1 && x.packs === null
                    ? `This quantity isn't a whole number of ${x.piece ? "pieces" : "packs"}.`
                    : x.piece ? "Fill in quantity and total price to see the figures." : "Fill in quantity, total price and sticks per pack to see the figures."}
              </p>
              {rowErrors.has(r.key) && <p className="text-xs text-danger-foreground">{rowErrors.get(r.key)}</p>}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary" onClick={() => setRows((prev) => [...prev, emptyRow()])}>
          <Plus className="h-4 w-4" /> Add row
        </button>
        <button type="button" className="btn btn-secondary" onClick={addNewProduct}>
          <Plus className="h-4 w-4" /> New product
        </button>
      </div>

      <dl className="grid grid-cols-3 gap-2 rounded-lg border border-border p-3 text-center text-sm">
        <div><dt className="text-xs text-muted-foreground">{billMode === "EXCLUSIVE_MRP" ? "GST value on MRP" : "Taxable"}</dt><dd className="font-semibold tabular-nums">{formatMoney(total((f) => f.taxable))}</dd></div>
        <div><dt className="text-xs text-muted-foreground">GST</dt><dd className="font-semibold tabular-nums">{formatMoney(total((f) => f.tax))}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Bill amount</dt><dd className="font-semibold tabular-nums">{formatMoney(total((f) => f.amount))}</dd></div>
      </dl>

      {error && <Alert kind="error">{error}</Alert>}
      {summary && (
        <Alert kind="success">
          {summary.map((r) => (
            <div key={r.row}>
              Row {r.row}: {r.action === "RESTOCK" ? "restocked" : "created"} {r.productName} — now {r.newStockQty} in stock
            </div>
          ))}
        </Alert>
      )}

      <button type="button" className="btn btn-primary w-full" disabled={submitting || !ready || !headerReady} onClick={() => void submit()}>
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        Inward bill ({filledRows.length} row{filledRows.length === 1 ? "" : "s"})
      </button>
    </div>
  );
}
