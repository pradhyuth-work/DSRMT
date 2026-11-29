"use client";

import { useMemo, useRef, useState } from "react";
import { Download, FileScan, Loader2, Plus, Trash2, Upload } from "lucide-react";
import type { BulkReceiveRow, BulkReceiveResultRow, ProductDTO, PurchaseDTO } from "@/lib/types";
import { formatMoney, round2 } from "@/lib/money";
import { convertQty, isPieceItem, purchaseLine, type QtyUnit } from "@/lib/purchase";
import { BILL_ALIASES } from "@/lib/bill-aliases";
import type { TaxMode } from "@/lib/gst";
import { ApiRequestError, api } from "./api-client";
import { Alert } from "./ui";
import { parseBill } from "@/lib/bill-parse";

/** Blank pack size, HSN, GST rate and MRP mean "use the product's saved value". */
interface GridRow {
  key: number;
  name: string;
  unitPrice: string;
  quantity: string;
  unit: QtyUnit;
  price: string;
  priceUnit: QtyUnit;
  sticksPerPack: string;
  hsnCode: string;
  gstRate: string;
  mrp: string;
}

let nextKey = 1;
const emptyRow = (patch: Partial<GridRow> = {}): GridRow => ({
  key: nextKey++, name: "", unitPrice: "", quantity: "", unit: "M", price: "", priceUnit: "M", sticksPerPack: "", hsnCode: "", gstRate: "", mrp: "", ...patch,
});

const CSV_HEADER = "name,quantity,unit,price,priceUnit,sticksPerPack,hsnCode,gstRate,mrp,unitPrice";
const TEMPLATE = `${CSV_HEADER}\nExisting Product Name,1.5,M,5000,M,10,24022090,40,,\nNew Product Name,100,PACKS,84,PACK,20,24022090,40,,199.00\n`;

const PRICE_MODES: { value: TaxMode; label: string }[] = [
  { value: "EXCLUSIVE", label: "Before GST (GST added on top)" },
  { value: "INCLUSIVE", label: "Includes GST" },
  { value: "MRP", label: "Includes GST, tax worked on MRP" },
];

/** Pack size from the supplier item-code mapping, for products never inwarded with one yet. */
const ALIAS_PACK = new Map(Object.values(BILL_ALIASES).map((a) => [a.product.trim().toLowerCase(), a.sticksPerPack]));

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Minimal CSV parser: comma-separated, double-quote escaping (a "" inside a quoted field is a literal quote). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else field += c;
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

function rowsFromCsv(text: string): GridRow[] {
  const parsed = parseCsv(text);
  if (parsed.length === 0) return [];
  const header = parsed[0].map((h) => h.trim().toLowerCase());
  const names = CSV_HEADER.toLowerCase().split(",");
  const hasHeader = header.some((h) => names.includes(h));
  return (hasHeader ? parsed.slice(1) : parsed).map((r) => {
    // Without a header row the columns are taken in the template's order.
    const get = (col: string) => r[hasHeader ? header.indexOf(col.toLowerCase()) : names.indexOf(col.toLowerCase())]?.trim() ?? "";
    return emptyRow({
      name: get("name"), quantity: get("quantity"), unit: /^pa/i.test(get("unit")) ? "PACK" : "M", price: get("price"),
      priceUnit: /^pa/i.test(get("priceUnit")) ? "PACK" : "M",
      sticksPerPack: get("sticksPerPack"), hsnCode: get("hsnCode"), gstRate: get("gstRate"), mrp: get("mrp"), unitPrice: get("unitPrice"),
    });
  });
}

/** Sentinel <select> value meaning "type a brand-new product name instead of picking one". */
const NEW_PRODUCT = "__new__";

export default function BulkReceiveModal({
  products,
  onDone,
  purchases = [],
}: {
  products: ProductDTO[];
  onDone: (message: string) => Promise<void>;
  /** Bills already entered: pre-fills the supplier and warns when a bill number repeats. */
  purchases?: PurchaseDTO[];
}) {
  const sortedProducts = useMemo(() => [...products].sort((a, b) => a.name.localeCompare(b.name)), [products]);
  /** Case-insensitive lookup so CSV/pasted names still map onto the dropdown's exact product names. */
  const productByName = useMemo(() => new Map(products.map((p) => [p.name.trim().toLowerCase(), p])), [products]);
  const [newProductKeys, setNewProductKeys] = useState<Set<number>>(new Set());
  const [rows, setRows] = useState<GridRow[]>([emptyRow()]);
  /** null = not typed yet, so the last bill's supplier is shown. */
  const [typedSupplier, setTypedSupplier] = useState<{ name: string; gstin: string } | null>(null);
  const supplier = typedSupplier ?? { name: purchases[0]?.supplierName ?? "", gstin: purchases[0]?.supplierGstin ?? "" };
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [priceMode, setPriceMode] = useState<TaxMode>("EXCLUSIVE");
  const [pasteText, setPasteText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Map<number, string>>(new Map());
  const [summary, setSummary] = useState<BulkReceiveResultRow[] | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const billInput = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState("");
  const [scanNotes, setScanNotes] = useState<string[]>([]);

  const typedNo = invoiceNo.trim().toUpperCase();
  const duplicate = typedNo
    ? purchases.find((p) => p.invoiceNo === typedNo && p.supplierGstin === supplier.gstin.trim().toUpperCase())
    : undefined;

  function loadRows(text: string) {
    const parsed = rowsFromCsv(text);
    if (parsed.length > 0) {
      // Snap names that match an existing product onto its exact name; anything else becomes a "new product" row.
      const newKeys = new Set<number>();
      const snapped = parsed.map((r) => {
        const match = productByName.get(r.name.trim().toLowerCase());
        if (match) return { ...r, name: match.name };
        if (r.name.trim()) newKeys.add(r.key);
        return r;
      });
      setNewProductKeys(newKeys);
      setRows(snapped);
      setSummary(null);
      setError(null);
      setRowErrors(new Map());
    }
  }

  function handleFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => loadRows(String(reader.result ?? ""));
    reader.readAsText(file);
  }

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
      const result = parseBill(text, products.map((p) => p.name));
      if (confidence !== null && confidence < 70) {
        result.warnings.unshift(
          "This photo is hard to read (small, blurry or too dense), so quantities may be wrong or missing. A PDF of the bill, or a closer straight-on photo, reads much better.",
        );
      }
      if (result.lines.length === 0) {
        setScanNotes(result.warnings);
        return;
      }
      const newKeys = new Set<number>();
      const notes = [...result.warnings];
      const filled: GridRow[] = result.lines.map((l) => {
        const row = emptyRow({
          name: l.productName ?? l.billText,
          quantity: String(l.milles ?? l.quantity),
          unit: l.milles === undefined ? "PACK" : "M",
          sticksPerPack: l.sticksPerPack ? String(l.sticksPerPack) : "",
        });
        if (!l.productName) {
          newKeys.add(row.key);
          notes.push(`"${l.billText}" didn't match an existing product — pick the right product in its row, or give it a selling price to add it as new.`);
        } else if (l.note) notes.push(`${l.productName}: ${l.note}`);
        return row;
      });
      setNewProductKeys(newKeys);
      setRows(filled);
      if (result.invoiceNumber) setInvoiceNo(result.invoiceNumber);
      if (result.invoiceDate) setInvoiceDate(result.invoiceDate.split("-").reverse().join("-"));
      notes.push("Scanned text can have mistakes — compare every product and quantity with the bill. Prices are not read: type the price on each row.");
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

  function downloadTemplate() {
    const blob = new Blob([TEMPLATE], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "stock-receive-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  const update = (key: number, patch: Partial<GridRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** The row with the product's saved values filled into whatever was left blank. */
  function resolve(r: GridRow) {
    const p = productByName.get(r.name.trim().toLowerCase());
    const sticks = r.sticksPerPack || String(p?.sticksPerPack ?? ALIAS_PACK.get(r.name.trim().toLowerCase()) ?? "");
    const hsn = r.hsnCode || (p?.hsnCode ?? "");
    const rate = r.gstRate || String(p?.gstRate ?? 40);
    const mrp = r.mrp || String(p?.mrp ?? "");
    const quantity = Number(r.quantity);
    // Piece items (Imli, Lemon) are always in pcs; everything else in M or packs.
    const piece = isPieceItem(r.name);
    const unit: QtyUnit = piece ? "PCS" : r.unit;
    const priceUnit: QtyUnit = piece ? "PCS" : r.priceUnit;
    const stickCount = piece ? 1 : Number(sticks);
    const packs = quantity > 0 && stickCount >= 1 ? convertQty(quantity, unit, stickCount).packs : null;
    const figures = purchaseLine({
      mode: priceMode, quantity, unit, sticksPerPack: stickCount, price: Number(r.price), priceUnit, gstRate: Number(rate), mrp: Number(mrp) || null,
    });
    return { piece, unit, priceUnit, stickCount, sticks, hsn, rate, mrp, packs, figures };
  }

  const isNewRow = (r: GridRow) => newProductKeys.has(r.key);
  const filledRows = rows.filter((r) => r.name.trim() || r.quantity.trim() || r.price.trim());
  const resolved = filledRows.map((r) => resolve(r));
  const ready =
    filledRows.length > 0 &&
    filledRows.every((r, i) => r.name.trim() && resolved[i].figures && /^\d{4,8}$/.test(resolved[i].hsn.trim()) && (!isNewRow(r) || Number(r.unitPrice) > 0));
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
        name: r.name.trim(),
        unitPrice: isNewRow(r) ? Number(r.unitPrice) : undefined,
        quantity: Number(r.quantity),
        unit: resolved[i].unit,
        price: Number(r.price),
        priceUnit: resolved[i].priceUnit,
        sticksPerPack: resolved[i].stickCount,
        hsnCode: resolved[i].hsn.trim(),
        gstRate: Number(resolved[i].rate),
        mrp: priceMode === "MRP" ? Number(resolved[i].mrp) : undefined,
      }));
      const { results } = await api.bulkReceive({
        supplierName: supplier.name.trim(), supplierGstin: supplier.gstin.trim(), invoiceNo: typedNo, invoiceDate, priceMode, rows: payloadRows,
      });
      // Clear the bill so a second tap can't post it again.
      setRows([emptyRow()]);
      setNewProductKeys(new Set());
      setInvoiceNo("");
      setInvoiceDate("");
      setPasteText("");
      setScanNotes([]);
      setSummary(results);
      await onDone(
        `Bill ${typedNo} inwarded: ${results.filter((r) => r.action === "RESTOCK").length} restocked, ${results.filter((r) => r.action === "CREATE").length} created`,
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
        <button type="button" className="btn btn-secondary" onClick={() => fileInput.current?.click()}>
          <Upload className="h-4 w-4" /> Upload CSV
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
            e.target.value = "";
          }}
        />
        <button type="button" className="btn btn-secondary" onClick={downloadTemplate}>
          <Download className="h-4 w-4" /> Download template
        </button>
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

      <div>
        <label className="label" htmlFor="paste-rows">Or paste rows (CSV, or straight from Excel/Sheets)</label>
        <textarea
          id="paste-rows"
          className="input h-20 font-mono text-xs"
          placeholder={`${CSV_HEADER}\nExisting Product Name,1.5,M,5000,M`}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          onBlur={() => pasteText.trim() && loadRows(pasteText)}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="sup-name">Supplier name</label>
          <input id="sup-name" className="input" maxLength={120} value={supplier.name} onChange={(e) => setTypedSupplier({ ...supplier, name: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="sup-gstin">Supplier GSTIN</label>
          <input id="sup-gstin" className="input uppercase" maxLength={15} value={supplier.gstin} onChange={(e) => setTypedSupplier({ ...supplier, gstin: e.target.value.toUpperCase() })} />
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
          <select id="price-mode" className="input" value={priceMode} onChange={(e) => setPriceMode(e.target.value as TaxMode)}>
            {PRICE_MODES.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>
      {duplicate && <Alert kind="warning">Bill {duplicate.invoiceNo} from this supplier is already inwarded.</Alert>}

      <p className="text-xs text-muted-foreground">
        For each row choose whether the quantity and the price are in <b>M</b> (1,000 sticks) or <b>packs</b>. Imli and Lemon are in <b>pcs</b>.
        Choose <b>+ New product…</b> only for a product that isn't in Inventory yet — then a selling price is required.
      </p>

      <div className="space-y-3">
        {rows.map((r) => {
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
                <div className="min-w-0 flex-1">
                  <select
                    className="input py-1"
                    aria-label="Product"
                    value={isNewRow(r) ? NEW_PRODUCT : (productByName.get(r.name.trim().toLowerCase())?.name ?? "")}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNewProductKeys((prev) => {
                        const next = new Set(prev);
                        if (v === NEW_PRODUCT) next.add(r.key);
                        else next.delete(r.key);
                        return next;
                      });
                      // A different product brings its own pack size, HSN, rate and MRP.
                      update(r.key, { name: v === NEW_PRODUCT ? "" : v, unitPrice: "", sticksPerPack: "", hsnCode: "", gstRate: "", mrp: "" });
                    }}
                  >
                    <option value="">Select product…</option>
                    {sortedProducts.map((p) => (
                      <option key={p.id} value={p.name}>{p.name}</option>
                    ))}
                    <option value={NEW_PRODUCT}>+ New product…</option>
                  </select>
                  {isNewRow(r) && (
                    <input className="input mt-1 py-1" value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} placeholder="New product name" />
                  )}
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
              {/* Quantity and price share one line, each with its unit in a fixed-width column; the rest sit below. */}
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    { label: "Quantity", key: "quantity", unitKey: "unit", unit: x.unit, options: [["M", "M"], ["PACK", "Packs"]] },
                    { label: "Price", key: "price", unitKey: "priceUnit", unit: x.priceUnit, options: [["M", "Per M"], ["PACK", "Per pack"]] },
                  ] as const
                ).map((c) => (
                  <div key={c.key} className="min-w-0">
                    <span className="label">{c.label}</span>
                    <div className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2">
                      <input className="input min-w-0 py-1" inputMode="decimal" aria-label={c.label} value={r[c.key]} onChange={(e) => update(r.key, { [c.key]: e.target.value })} />
                      <select className="input min-w-0 py-1" aria-label={`${c.label} unit`} value={c.unit} disabled={x.piece} onChange={(e) => update(r.key, { [c.unitKey]: e.target.value as QtyUnit })}>
                        {x.piece ? (
                          <option value="PCS">{c.key === "price" ? "Per pc" : "Pcs"}</option>
                        ) : (
                          c.options.map(([value, text]) => <option key={value} value={value}>{text}</option>)
                        )}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3">
                {!x.piece && field("Sticks per pack", x.sticks, "sticksPerPack", "numeric")}
                {field("HSN", x.hsn, "hsnCode", "numeric")}
                {field("GST %", x.rate, "gstRate")}
                {priceMode === "MRP" && field(x.piece ? "MRP per pc" : "MRP per pack", x.mrp, "mrp")}
                {isNewRow(r) && field("Selling price", r.unitPrice, "unitPrice")}
              </div>
              <p className="text-xs text-muted-foreground">
                {x.figures
                  ? `${x.figures.packs} ${x.piece ? "pcs" : "packs"} · Taxable ${formatMoney(x.figures.taxable)} · GST ${formatMoney(x.figures.tax)} · Amount ${formatMoney(x.figures.amount)}`
                  : r.quantity && x.stickCount >= 1 && x.packs === null
                    ? `This quantity isn't a whole number of ${x.piece ? "pieces" : "packs"}.`
                    : x.piece ? "Fill in quantity and price to see the figures." : "Fill in quantity, price and sticks per pack to see the figures."}
              </p>
              {rowErrors.has(r.key) && <p className="text-xs text-danger-foreground">{rowErrors.get(r.key)}</p>}
            </div>
          );
        })}
      </div>
      <button type="button" className="btn btn-secondary" onClick={() => setRows((prev) => [...prev, emptyRow()])}>
        <Plus className="h-4 w-4" /> Add row
      </button>

      <dl className="grid grid-cols-3 gap-2 rounded-lg border border-border p-3 text-center text-sm">
        <div><dt className="text-xs text-muted-foreground">Taxable</dt><dd className="font-semibold tabular-nums">{formatMoney(total((f) => f.taxable))}</dd></div>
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
