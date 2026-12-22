"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownCircle, Download, History, Loader2, PackagePlus, ReceiptText, Trash2 } from "lucide-react";
import type { ProductDTO, PurchaseDTO, StockMovementDTO, SupplierDTO } from "@/lib/types";
import { formatMoney } from "@/lib/money";
import { PageHead } from "./billing-ui";
import { UNIT_LABEL, perLabel } from "@/lib/purchase";
import { api } from "./api-client";
import { Alert, EmptyState, PAGE_SIZE, Pagination, formatDate, usePagination } from "./ui";
import { DateRangeFilter, type DateRange } from "./date-range";
import BulkReceiveModal from "./BulkReceiveModal";

/**
 * Admin-only purchase-inwarding workspace: the bulk-receive form (previously a Stock-tab
 * modal) plus its own history, scoped to RECEIVE movements only — everything else on the
 * combined Stock movements log (dispatches, adjustments) is noise here. The movements prop
 * is the unfiltered recent log loaded with the rest of the dashboard; picking a date range
 * fetches a scoped list instead, same self-fetch pattern used in Stock.
 */
export default function InventoryInwarding({
  products,
  movements,
  onSaved,
}: {
  products: ProductDTO[];
  movements: StockMovementDTO[];
  onSaved: () => Promise<void>;
}) {
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [range, setRange] = useState<DateRange>({});
  const [rangedMovements, setRangedMovements] = useState<StockMovementDTO[] | null>(null);
  const [movementsError, setMovementsError] = useState<string | null>(null);

  // Always ask for receipts alone, all time included: the dashboard's recent log is capped
  // across every kind of movement, so older receipts fall off it.
  const loadRanged = useCallback(async () => {
    try {
      setRangedMovements(await api.stockMovements({ ...range, type: "RECEIVE" }));
      setMovementsError(null);
    } catch (err) {
      setMovementsError(err instanceof Error ? err.message : "Failed to load inward history");
    }
  }, [range]);

  const [downloading, setDownloading] = useState(false);
  async function downloadCsv() {
    setDownloading(true);
    setMovementsError(null);
    try {
      await api.downloadInwardCsv(range);
    } catch (err) {
      setMovementsError(err instanceof Error ? err.message : "Failed to download CSV");
    } finally {
      setDownloading(false);
    }
  }

  useEffect(() => {
    void loadRanged();
  }, [loadRanged]);

  const receipts = (rangedMovements ?? movements).filter((m) => m.type === "RECEIVE");
  const page = usePagination(receipts);

  const [purchases, setPurchases] = useState<PurchaseDTO[]>([]);
  const loadPurchases = useCallback(async () => {
    try {
      setPurchases(await api.purchases());
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Failed to load purchase bills" });
    }
  }, []);
  useEffect(() => {
    void loadPurchases();
  }, [loadPurchases]);
  const bills = usePagination(purchases);

  // The supplier master, built from past bills — refreshed after a submit too, so a
  // brand-new supplier just entered shows up as a real pick, not stuck as "+ New supplier…".
  const [suppliers, setSuppliers] = useState<SupplierDTO[]>([]);
  const loadSuppliers = useCallback(async () => {
    try {
      setSuppliers(await api.suppliers());
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Failed to load suppliers" });
    }
  }, []);
  useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  async function done(text: string) {
    setMessage({ kind: "success", text });
    await Promise.all([onSaved(), loadRanged(), loadPurchases(), loadSuppliers()]);
  }

  async function remove(p: PurchaseDTO) {
    if (!window.confirm(`Delete bill ${p.invoiceNo} from ${p.supplierName}? Its packs are taken back out of stock. This can't be undone.`)) return;
    try {
      await api.deletePurchase(p.id);
      await done(`Bill ${p.invoiceNo} deleted and its stock taken back out`);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not delete the bill" });
    }
  }

  return (
    <div className="space-y-6">
      <PageHead title="Inventory inwarding" sub="Enter the supplier bill with its prices. Stock goes up and the bill joins the purchase GST reports." />
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <div className="card p-5">
        <div className="mb-4">
          <p className="font-mono-app text-[10px] uppercase tracking-[.18em] text-muted-foreground">Inwarding</p>
          <h2 className="mt-1 flex items-center gap-2 text-lg font-bold tracking-[-.02em]">
            <PackagePlus className="h-5 w-5 text-primary" /> Record inventory purchase
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">All figures are saved as entered, so check the totals against the paper bill.</p>
        </div>
        <BulkReceiveModal products={products} onDone={done} purchases={purchases} suppliers={suppliers} />
      </div>

      <div className="card">
        <h2 className="flex items-center gap-2 border-b border-border px-5 py-3 font-semibold">
          <ReceiptText className="h-4 w-4 text-primary" /> Purchase bills
        </h2>
        {purchases.length === 0 ? (
          <EmptyState>No purchase bills with prices yet.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {bills.pageItems.map((p, i) => (
              <li key={p.id} className="flex items-start justify-between gap-3 px-5 py-2.5 text-sm">
                <span className="w-7 shrink-0 tabular-nums text-muted-foreground">{(bills.page - 1) * PAGE_SIZE + i + 1}.</span>
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer">
                    <span className="font-medium">{p.invoiceNo} · {p.supplierName}</span>
                    <span className="block font-mono-app text-xs font-semibold text-primary">{p.entryNo}</span>
                    <span className="block text-xs text-muted-foreground">
                      {p.invoiceDate.split("-").reverse().join("-")} · Taxable {formatMoney(p.taxable)} · GST {formatMoney(p.tax)} · Total {formatMoney(p.amount)}
                    </span>
                  </summary>
                  <ol className="mt-1 list-inside list-decimal text-xs text-muted-foreground">
                    {p.lines.map((l) => (
                      <li key={l.id}>{l.productName}: {l.quantity} {UNIT_LABEL[l.quantityUnit]} = {l.packs} {l.quantityUnit === "PCS" ? "pcs" : "packs"} · {formatMoney(l.amount)} (@ {formatMoney(l.price)}/{perLabel(l.priceUnit)})</li>
                    ))}
                  </ol>
                </details>
                <button type="button" className="rounded p-1.5 text-muted-foreground hover:bg-danger hover:text-danger-foreground" onClick={() => void remove(p)} aria-label={`Delete bill ${p.invoiceNo}`}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <Pagination page={bills.page} totalPages={bills.totalPages} totalItems={bills.totalItems} pageSize={PAGE_SIZE} onPageChange={bills.setPage} />
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <History className="h-4 w-4 text-primary" /> Inward history
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <DateRangeFilter value={range} onChange={setRange} />
            <button type="button" className="btn btn-secondary" onClick={() => void downloadCsv()} disabled={downloading}>
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Download CSV
            </button>
          </div>
        </div>
        {movementsError && (
          <div className="px-5 py-3">
            <Alert kind="error">{movementsError}</Alert>
          </div>
        )}
        {receipts.length === 0 ? (
          <EmptyState>No inwards {range.from || range.to ? "in this range" : "yet"}.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {page.pageItems.map((m, i) => (
              <li key={m.id} className="flex items-start justify-between gap-3 px-5 py-2.5 text-sm">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="w-7 shrink-0 tabular-nums text-muted-foreground">{(page.page - 1) * PAGE_SIZE + i + 1}.</span>
                  <ArrowDownCircle className="mt-0.5 h-4 w-4 shrink-0 text-success-foreground" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{m.productName}</p>
                    <p className="text-xs text-muted-foreground">
                      {m.supplierRef || "No supplier reference"}
                      {m.reason && <> · {m.reason}</>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(m.createdAt)} · {m.staffName}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-semibold tabular-nums text-success-foreground">+{m.change}</span>
              </li>
            ))}
          </ul>
        )}
        <Pagination page={page.page} totalPages={page.totalPages} totalItems={page.totalItems} pageSize={PAGE_SIZE} onPageChange={page.setPage} />
      </div>
    </div>
  );
}
