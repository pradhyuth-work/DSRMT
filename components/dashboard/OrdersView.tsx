"use client";

import { useCallback, useMemo, useState } from "react";
import { AlertTriangle, ArrowUpRight, Ban, ClipboardList, Download, FileCheck, Loader2, Minus, Pencil, Plus, Printer, Search, Trash2, Truck, X } from "lucide-react";
import type { AuthUser, FulfilmentStatus, OrderDTO, OutletDTO } from "@/lib/types";
import { formatMoney, round2, splitOrderGst } from "@/lib/money";
import { lineAmount } from "@/lib/gst";
import { api } from "./api-client";
import { Alert, EmptyState, FulfilmentBadge, Modal, PAGE_SIZE, Pagination, StatusBadge, formatDate, usePagination } from "./ui";
import { Combobox } from "./Combobox";
import { RangePicker } from "./RangePicker";
import type { DateRange } from "./date-range";
import { billKey } from "@/lib/bill-search";
import { useOrderSearch } from "./useOrderSearch";
import type { DashboardData } from "./Dashboard";

type Filter = FulfilmentStatus | "ALL";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "PENDING", label: "Pending" },
  { id: "BILLED", label: "Billed" },
  { id: "DISPATCHED", label: "Dispatched" },
  { id: "CANCELLED", label: "Cancelled" },
  { id: "ALL", label: "All" },
];

/** The order's bill number for messages and headings — orders aren't given one until billed. */
const orderLabel = (o: OrderDTO) => (o.invoiceNumber ? `Bill #${o.invoiceNumber}` : "This order");

export default function OrdersView({
  data,
  user,
  onSaved,
  onOpenBilling,
  startOn = "PENDING",
}: {
  data: DashboardData;
  user: AuthUser;
  onSaved: () => Promise<void>;
  /** Switches the app to Billing mode on this order. */
  onOpenBilling?: (orderId: string) => void;
  /** The queue shown first. */
  startOn?: FulfilmentStatus;
}) {
  // Everyone lands on the pending queue — the list that actually needs action today.
  const [filter, setFilter] = useState<Filter>(startOn);
  // Only meaningful for admin/stock, who see every agent's orders — agents only ever see
  // their own regardless, so the filter is never shown to them.
  const [agentFilter, setAgentFilter] = useState("");
  const [billSearch, setBillSearch] = useState("");
  const [dateRange, setDateRange] = useState<DateRange>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<OrderDTO | null>(null);
  const [billingOutside, setBillingOutside] = useState<OrderDTO | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState<OrderDTO | null>(null);
  // Outlet whose details are open — set by tapping the outlet name on an order card.
  const [viewingOutlet, setViewingOutlet] = useState<{ name: string; outlet: OutletDTO | null } | null>(null);
  const closeEdit = useCallback(() => setEditing(null), []);

  const outletById = useMemo(() => new Map(data.outlets.map((o) => [o.id, o])), [data.outlets]);
  const productById = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  // Product summaries list in product code order.
  const codeOf = useCallback((id: string) => productById.get(id)?.productCode ?? Number.MAX_SAFE_INTEGER, [productById]);

  const agentOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const o of data.outlets) {
      if (o.agentId) byId.set(o.agentId, o.agentName ?? o.agentId);
    }
    return [...byId.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [data.outlets]);

  const byAgent = useCallback(
    (o: OrderDTO) => !agentFilter || outletById.get(o.outletId)?.agentId === agentFilter,
    [agentFilter, outletById],
  );
  const byDate = useCallback(
    (o: OrderDTO) => (!dateRange.from || o.createdAt >= dateRange.from) && (!dateRange.to || o.createdAt <= dateRange.to),
    [dateRange],
  );

  const billQuery = billKey(billSearch);
  const { orders: searchable, searching, failed: searchFailed } = useOrderSearch(data.orders, billSearch);

  const orders = useMemo(() => {
    // A bill-number search looks across every status — bill numbers only exist on
    // billed+ orders, so honouring the status tab too would hide results on Pending/All.
    if (billQuery) {
      return searchable.filter((o) => o.invoiceNumber && billKey(o.invoiceNumber).includes(billQuery)).filter(byAgent).filter(byDate);
    }
    const list = (filter === "ALL" ? data.orders : data.orders.filter((o) => o.fulfilmentStatus === filter)).filter(byAgent).filter(byDate);
    // Oldest first for the pending/billed queues so the longest-waiting order is on top.
    return filter === "PENDING" || filter === "BILLED" ? [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : list;
  }, [data.orders, searchable, filter, byAgent, byDate, billQuery]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { ALL: 0, PENDING: 0, BILLED: 0, DISPATCHED: 0, CANCELLED: 0 };
    for (const o of data.orders.filter(byAgent).filter(byDate)) {
      c.ALL++;
      c[o.fulfilmentStatus]++;
    }
    return c;
  }, [data.orders, byAgent, byDate]);

  // Billing and dispatch are done by the same office/warehouse staff, in that order.
  const canBill = user.role === "admin" || user.role === "stock";
  // Billing mode (the GST invoice desk) is admin-only; stock still logs bills made outside the app.
  const canBillInApp = user.role === "admin";
  const canDispatch = user.role === "admin" || user.role === "stock";

  // Print all: every order still in Billed status (not yet dispatched) with an in-app GST invoice, within the list now shown (agent, date, search), oldest bill first.
  const [printing, setPrinting] = useState(false);
  const printable = useMemo(
    () => orders.filter((o) => o.invoiceNumber && !o.billedOutside && o.fulfilmentStatus === "BILLED")
      .sort((a, b) => (a.billedAt ?? "").localeCompare(b.billedAt ?? "")),
    [orders],
  );
  async function printAll() {
    setPrinting(true);
    try { await api.printInvoices(printable.map((o) => o.id)); }
    catch (e) { setMessage({ kind: "error", text: e instanceof Error ? e.message : "Could not print" }); }
    setPrinting(false);
  }

  // When looking at the billed queue, group by the outlet's field agent so stock/admin can
  // hand over everything a route needs in one dispatch instead of one click per order. Only
  // surfaced when there's actually more than one order to combine.
  const agentGroups = useMemo(() => {
    if (filter !== "BILLED" || !canDispatch) return [];
    const groups = new Map<string, { key: string; agentName: string; orders: OrderDTO[]; total: number }>();
    for (const o of orders) {
      const outlet = outletById.get(o.outletId);
      const key = outlet?.agentId ?? "__none__";
      const agentName = outlet?.agentName ?? "No field agent assigned";
      const g = groups.get(key) ?? { key, agentName, orders: [], total: 0 };
      g.orders.push(o);
      g.total = round2(g.total + o.totalAmount);
      groups.set(key, g);
    }
    return [...groups.values()].filter((g) => g.orders.length > 1).sort((a, b) => b.orders.length - a.orders.length);
  }, [orders, filter, canDispatch, outletById]);

  const [bulkDispatchingKey, setBulkDispatchingKey] = useState<string | null>(null);
  const [dispatchPreview, setDispatchPreview] = useState<{ key: string; agentName: string; orders: OrderDTO[] } | null>(null);
  async function dispatchGroup(g: { key: string; agentName: string; orders: OrderDTO[] }) {
    setBulkDispatchingKey(g.key);
    setMessage(null);
    try {
      const { orders: dispatched } = await api.dispatchBulk({ orderIds: g.orders.map((o) => o.id) });
      setMessage({ kind: "success", text: `${dispatched.length} orders dispatched for ${g.agentName}` });
      setDispatchPreview(null);
      await onSaved();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Failed to dispatch orders" });
    } finally {
      setBulkDispatchingKey(null);
    }
  }

  // Per-SKU quantities across every order in the group, so stock/admin can see exactly what
  // will leave the warehouse before committing to the dispatch.
  const dispatchPreviewTotals = useMemo(() => {
    if (!dispatchPreview) return [];
    const totals = new Map<string, { productId: string; productName: string; quantity: number }>();
    for (const o of dispatchPreview.orders) {
      for (const i of o.items) {
        const t = totals.get(i.productId) ?? { productId: i.productId, productName: i.productName, quantity: 0 };
        t.quantity += i.quantity;
        totals.set(i.productId, t);
      }
    }
    return [...totals.values()].sort((a, b) => codeOf(a.productId) - codeOf(b.productId));
  }, [dispatchPreview, codeOf]);

  // Field agents get a summary sheet of their BILLED orders only (not pending, dispatched or
  // cancelled): per-product quantities plus order count and combined value, regardless of the
  // status tab currently shown.
  const [showBilledSummary, setShowBilledSummary] = useState(false);
  const billedSummary = useMemo(() => {
    if (user.role !== "agent") return null;
    const billed = data.orders.filter((o) => o.fulfilmentStatus === "BILLED");
    const totals = new Map<string, { productId: string; productName: string; quantity: number }>();
    let amount = 0;
    for (const o of billed) {
      amount = round2(amount + o.totalAmount);
      for (const i of o.items) {
        const t = totals.get(i.productId) ?? { productId: i.productId, productName: i.productName, quantity: 0 };
        t.quantity += i.quantity;
        totals.set(i.productId, t);
      }
    }
    return {
      orderCount: billed.length,
      amount,
      products: [...totals.values()].sort((a, b) => codeOf(a.productId) - codeOf(b.productId)),
    };
  }, [data.orders, user.role, codeOf]);

  const canCancel = (o: OrderDTO) =>
    user.role === "admin"
      ? o.fulfilmentStatus !== "CANCELLED" && o.paidAmount === 0
      : user.role === "agent" && o.fulfilmentStatus === "PENDING" && o.paidAmount === 0;
  const canEdit = (o: OrderDTO) => (user.role === "admin" || user.role === "agent") && o.fulfilmentStatus === "PENDING";

  const ordersPage = usePagination(orders);

  const [downloading, setDownloading] = useState(false);
  async function downloadCsv() {
    setDownloading(true);
    setMessage(null);
    try {
      await api.downloadOrdersCsv(filter === "ALL" ? undefined : filter);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Failed to download CSV" });
    } finally {
      setDownloading(false);
    }
  }

  async function run(id: string, action: () => Promise<OrderDTO>, success: string) {
    setBusyId(id);
    setMessage(null);
    try {
      await action();
      // Reload first, so the message never sits above the old switch and prices.
      await onSaved();
      setMessage({ kind: "success", text: success });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className={`tabs-scroll flex min-w-0 max-w-full gap-2 overflow-x-auto transition ${billQuery ? "opacity-50" : ""}`}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => {
                setFilter(f.id);
                setBillSearch("");
              }}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                filter === f.id && !billQuery
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-input bg-card text-muted-foreground hover:bg-secondary"
              }`}
            >
              {f.label} <span className="opacity-70">({counts[f.id]})</span>
            </button>
          ))}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative w-full sm:w-auto">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              className="input h-10 w-full pl-9 sm:w-44"
              placeholder="Search bill number…"
              aria-label="Search by bill number"
              value={billSearch}
              onChange={(e) => setBillSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-1">
            <RangePicker
              className="w-44"
              from={dateRange.from?.slice(0, 10) ?? ""}
              to={dateRange.to?.slice(0, 10) ?? ""}
              onChange={(from, to) => setDateRange({ from: `${from}T00:00:00.000+05:30`, to: `${to}T23:59:59.999+05:30` })}
            />
            {(dateRange.from || dateRange.to) && (
              <button
                type="button"
                className="focus-ring shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                onClick={() => setDateRange({})}
                aria-label="Clear date range"
                title="Clear date range"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {user.role !== "agent" && agentOptions.length > 0 && (
            <Combobox
              className="min-w-[calc(50%-0.25rem)] flex-1 sm:w-44 sm:min-w-0 sm:flex-none"
              value={agentFilter}
              onChange={setAgentFilter}
              ariaLabel="Filter by field agent"
              placeholder="All field agents"
              options={[{ value: "", label: "All field agents" }, ...agentOptions]}
            />
          )}
          {billedSummary && (
            <button type="button" className="btn btn-secondary shrink-0" onClick={() => setShowBilledSummary(true)}>
              <ClipboardList className="h-4 w-4" />
              Billed summary
            </button>
          )}
          {canBillInApp && printable.length > 0 && (
            <button type="button" className="btn btn-secondary shrink-0" disabled={printing} onClick={() => void printAll()} title="Print every billed invoice shown, A5 on the top half of an A4 sheet">
              {printing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
              Print all ({printable.length})
            </button>
          )}
          <button type="button" className="btn btn-secondary shrink-0" disabled={downloading || orders.length === 0} onClick={() => void downloadCsv()}>
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download CSV
          </button>
        </div>
      </div>

      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {searchFailed && <Alert kind="warning">Could not check older bills. Only the latest orders were searched.</Alert>}

      {agentGroups.length > 0 && (
        <div className="space-y-2">
          {agentGroups.map((g) => (
            <div key={g.key} className="card flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate font-semibold">{g.agentName}</p>
                <p className="text-xs text-muted-foreground">
                  {g.orders.length} orders ready · {formatMoney(g.total)} combined
                </p>
              </div>
              <button type="button" className="btn btn-primary h-10 shrink-0 text-sm" onClick={() => setDispatchPreview(g)}>
                <Truck className="h-4 w-4" />
                Dispatch all {g.orders.length}
              </button>
            </div>
          ))}
        </div>
      )}

      {orders.length === 0 ? (
        <div className="card">
          <EmptyState>{searching ? "Searching older bills…" : billQuery ? `No bill matches “${billSearch.trim()}”.` : "No orders here."}</EmptyState>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ordersPage.pageItems.map((o) => {
            const busy = busyId === o.id;
            const outlet = outletById.get(o.outletId);
            const outletGst = outlet?.gstNumber ?? null;
            const outletRoute = outlet?.routeName ?? null;
            return (
              <article key={o.id} className="card order-card flex min-w-0 flex-col p-4" data-status={o.fulfilmentStatus}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className={`font-mono text-sm font-semibold ${o.invoiceNumber ? "" : "text-muted-foreground"}`}>
                      {o.invoiceNumber ? `Bill #${o.invoiceNumber}` : "Not billed yet"}
                    </p>
                    {o.invoiceNumber && o.billedOutside && (
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Billed outside app — no GST invoice here</p>
                    )}
                    <button
                      type="button"
                      className="focus-ring mt-0.5 inline-flex max-w-full items-center gap-1.5 text-left font-[family-name:var(--app-font-display)] text-[26px] font-semibold uppercase leading-none tracking-[.04em] transition active:scale-[.97]"
                      onClick={() => setViewingOutlet({ name: o.outletName, outlet: outlet ?? null })}
                      aria-label={`View details of ${o.outletName}`}
                    >
                      <span className="min-w-0 break-words">{o.outletName}</span>
                      <ArrowUpRight className="h-6 w-6 shrink-0 text-accent" aria-hidden />
                    </button>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(o.createdAt)}
                      {user.role !== "agent" && <> · by {o.staffName}</>}
                      {outletRoute && <> · {outletRoute}</>}
                    </p>
                    <p className="font-mono text-[11px] text-muted-foreground">GSTIN: {outletGst ?? "Not on file"}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <FulfilmentBadge status={o.fulfilmentStatus} />
                    <StatusBadge status={o.status} />
                  </div>
                </div>

                <ul className="my-3 space-y-1.5 border-y border-border py-2 text-sm">
                  {o.items.map((i) => {
                    const schemeAvailable = productById.get(i.productId)?.schemePrice != null;
                    return (
                      <li key={i.productId}>
                        <div className="flex justify-between gap-2">
                          <span className="min-w-0 break-words">
                            <span className="text-accent">{i.quantity} ×</span> {i.productName}
                          </span>
                          <span className="shrink-0 tabular-nums font-medium">{formatMoney(i.subtotal)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span>Unit price {formatMoney(i.unitPrice)}/pc</span>
                          <span className="tabular-nums">{i.gstAmount === null ? "GST: MRP missing" : `GST ${formatMoney(i.gstAmount / i.quantity)}/pc`}</span>
                        </div>
                        {user.role !== "stock" && (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={i.hasScheme}
                            disabled={busy || o.fulfilmentStatus !== "PENDING" || (!i.hasScheme && !schemeAvailable)}
                            onClick={() =>
                              void run(
                                o.id,
                                () => api.toggleScheme(o.id, i.productId, !i.hasScheme),
                                `${i.productName} on ${orderLabel(o).replace("This", "this")} switched to ${!i.hasScheme ? "scheme" : "normal"} pricing`,
                              )
                            }
                            title={
                              o.fulfilmentStatus !== "PENDING"
                                ? "Locked — this order has already been billed"
                                : !i.hasScheme && !schemeAvailable
                                  ? "No scheme price set for this product"
                                  : undefined
                            }
                            className="mt-1 inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <span
                              className={`relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors ${
                                i.hasScheme ? "bg-[#2fd0c0]" : "bg-border"
                              }`}
                            >
                              <span
                                className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${
                                  i.hasScheme ? "translate-x-[14px]" : "translate-x-0.5"
                                }`}
                              />
                            </span>
                            <span className="text-[11px] font-medium text-muted-foreground">Scheme price</span>
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {(() => {
                  const split = splitOrderGst(o.totalAmount, o.items);
                  return (
                    <dl className="mb-2 grid grid-cols-2 gap-2 border-b border-border pb-2 text-xs">
                      <div>
                        <dt className="text-muted-foreground">Basic price</dt>
                        <dd className="tabular-nums">{split ? formatMoney(split.basic) : "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">GST</dt>
                        <dd className="tabular-nums">{split ? formatMoney(split.gst) : "—"}</dd>
                      </div>
                    </dl>
                  );
                })()}
                <dl className="grid grid-cols-[repeat(3,auto)] justify-between gap-2 whitespace-nowrap text-xs">
                  <div>
                    <dt className="text-muted-foreground">Total</dt>
                    <dd className="font-semibold tabular-nums">{formatMoney(o.totalAmount)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Paid</dt>
                    <dd className="tabular-nums text-success-foreground">{formatMoney(o.paidAmount)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Balance</dt>
                    <dd className="tabular-nums text-warning-foreground">{formatMoney(o.balanceDue)}</dd>
                  </div>
                </dl>
                {o.totalAmount > 0 && (
                  <div className="paid-meter" aria-hidden="true">
                    <i style={{ width: `${Math.min(100, Math.max(0, (o.paidAmount / o.totalAmount) * 100))}%` }} />
                  </div>
                )}

                {o.billedAt && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Billed {formatDate(o.billedAt)}
                    {o.billedByName && <> by {o.billedByName}</>}
                  </p>
                )}
                {o.dispatchedAt && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Dispatched {formatDate(o.dispatchedAt)}
                    {o.dispatchedByName && <> by {o.dispatchedByName}</>}
                  </p>
                )}
                {o.cancelledAt && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Cancelled {formatDate(o.cancelledAt)}
                    {o.cancelledByName && <> by {o.cancelledByName}</>}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap gap-2 pt-3">
                  {canBillInApp && o.fulfilmentStatus === "PENDING" && (
                    <button className="btn btn-primary h-11 flex-1 text-sm" disabled={busy} onClick={() => onOpenBilling?.(o.id)}>
                      <FileCheck className="h-4 w-4" /> Bill in Billing mode
                    </button>
                  )}
                  {canBill && o.fulfilmentStatus === "PENDING" && (
                    <button className="btn btn-secondary h-11 w-full text-sm" disabled={busy} onClick={() => setBillingOutside(o)}>
                      Billed outside the app
                    </button>
                  )}
                  {canDispatch && o.fulfilmentStatus === "BILLED" && (
                    <button
                      className="btn btn-primary h-11 flex-1 text-sm"
                      disabled={busy}
                      onClick={() => void run(o.id, () => api.dispatchOrder(o.id), `${orderLabel(o)} dispatched`)}
                    >
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
                      Dispatch
                    </button>
                  )}
                  {o.invoiceNumber && !o.billedOutside && o.fulfilmentStatus !== "CANCELLED" && (
                    <button
                      className="btn btn-secondary h-11 shrink-0 gap-1 !px-3 text-xs"
                      onClick={() => { api.downloadInvoiceImage(o.id).catch((e) => setMessage({ kind: "error", text: e instanceof Error ? e.message : "Could not download the invoice" })); }}
                      aria-label={`Invoice image for ${orderLabel(o)}`}
                      title="Download the invoice as an image"
                    >
                      <Download className="h-4 w-4" /> Image
                    </button>
                  )}
                  {canEdit(o) && (
                    <button
                      className="btn btn-secondary h-11 w-11 shrink-0 !px-0"
                      disabled={busy}
                      onClick={() => setEditing(o)}
                      aria-label={`Edit ${orderLabel(o)}`}
                      title="Edit"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                  {canCancel(o) && (
                    <button
                      className="btn btn-secondary h-11 flex-1 text-sm text-danger-foreground"
                      disabled={busy}
                      onClick={() => setConfirmingCancel(o)}
                    >
                      <Ban className="h-4 w-4" /> Cancel order
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {ordersPage.totalPages > 1 && (
        <div className="card">
          <Pagination
            page={ordersPage.page}
            totalPages={ordersPage.totalPages}
            totalItems={ordersPage.totalItems}
            pageSize={PAGE_SIZE}
            onPageChange={ordersPage.setPage}
          />
        </div>
      )}

      <Modal open={!!billingOutside} title="Billed outside the app" onClose={() => setBillingOutside(null)}>
        {billingOutside && (
          <BillOutsideForm
            order={billingOutside}
            onDone={async (text) => {
              setBillingOutside(null);
              setMessage({ kind: "success", text });
              await onSaved();
            }}
          />
        )}
      </Modal>

      <Modal open={!!editing} title={`Edit order — ${editing?.outletName ?? ""}`} onClose={closeEdit}>
        {editing && (
          <EditOrderForm
            key={editing.id}
            order={editing}
            data={data}
            onDone={async (text) => {
              setEditing(null);
              setMessage({ kind: "success", text });
              await onSaved();
            }}
          />
        )}
      </Modal>

      <Modal open={!!viewingOutlet} title="Outlet details" onClose={() => setViewingOutlet(null)}>
        {viewingOutlet && (
          <div className="space-y-4">
            <p className="font-[family-name:var(--app-font-display)] text-4xl font-semibold uppercase leading-none tracking-[.04em]">{viewingOutlet.name}</p>
            {viewingOutlet.outlet ? (
              <dl className="space-y-3 border-y border-border py-3 text-sm">
                <div>
                  <dt className="text-[10px] uppercase tracking-[.2em] text-muted-foreground">Phone</dt>
                  <dd>
                    {viewingOutlet.outlet.phone ? (
                      <a className="text-accent underline underline-offset-4" href={`tel:${viewingOutlet.outlet.phone}`}>
                        {viewingOutlet.outlet.phone}
                      </a>
                    ) : (
                      "Not on file"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[.2em] text-muted-foreground">Address</dt>
                  <dd className="whitespace-pre-line">{viewingOutlet.outlet.address || "Not on file"}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-[.2em] text-muted-foreground">GSTIN</dt>
                  <dd className="font-mono">{viewingOutlet.outlet.gstNumber ?? "Not on file"}</dd>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-[10px] uppercase tracking-[.2em] text-muted-foreground">Route</dt>
                    <dd>{viewingOutlet.outlet.routeName ?? "No route assigned"}</dd>
                  </div>
                  <div>
                    <dt className="text-[10px] uppercase tracking-[.2em] text-muted-foreground">Field agent</dt>
                    <dd>{viewingOutlet.outlet.agentName ?? "No field agent assigned"}</dd>
                  </div>
                </div>
              </dl>
            ) : (
              <EmptyState>Details for this outlet aren't available.</EmptyState>
            )}
            <button type="button" className="btn btn-secondary h-12 w-full text-base" onClick={() => setViewingOutlet(null)}>
              Close
            </button>
          </div>
        )}
      </Modal>

      <Modal open={!!confirmingCancel} title="Cancel this order?" onClose={() => setConfirmingCancel(null)}>
        {confirmingCancel && (
          <div className="space-y-5">
            <div className="flex items-start gap-3 rounded-xl bg-warning p-4">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning-foreground" />
              <div className="text-sm">
                <p className="font-semibold">{orderLabel(confirmingCancel)} — {confirmingCancel.outletName}</p>
                <p className="mt-1 text-foreground">
                  {formatMoney(confirmingCancel.totalAmount)}
                  {(confirmingCancel.fulfilmentStatus === "BILLED" || confirmingCancel.fulfilmentStatus === "DISPATCHED") && " · its stock will be returned"}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button className="btn btn-secondary h-12 text-base" onClick={() => setConfirmingCancel(null)}>
                Keep order
              </button>
              <button
                className="btn h-12 bg-danger-foreground text-base text-background hover:bg-danger-foreground"
                disabled={busyId === confirmingCancel.id}
                onClick={() => {
                  const order = confirmingCancel;
                  setConfirmingCancel(null);
                  void run(order.id, () => api.cancelOrder(order.id), `${orderLabel(order)} cancelled`);
                }}
              >
                {busyId === confirmingCancel.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
                Yes, cancel
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={showBilledSummary && !!billedSummary} title="Billed orders summary" onClose={() => setShowBilledSummary(false)}>
        {billedSummary && (
          <div className="space-y-4">
            {billedSummary.orderCount === 0 ? (
              <EmptyState>No billed orders right now.</EmptyState>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {billedSummary.orderCount} billed order{billedSummary.orderCount === 1 ? "" : "s"} · {formatMoney(billedSummary.amount)} combined
                </p>
                <ul className="max-h-80 space-y-1.5 overflow-y-auto border-y border-border py-2 text-sm">
                  {billedSummary.products.map((s) => (
                    <li key={s.productId} className="flex justify-between gap-2">
                      <span className="min-w-0 truncate">{s.productName}</span>
                      <span className="shrink-0 tabular-nums font-semibold">{s.quantity}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button type="button" className="btn btn-secondary h-12 w-full text-base" onClick={() => setShowBilledSummary(false)}>
              Close
            </button>
          </div>
        )}
      </Modal>

      <Modal open={!!dispatchPreview} title={`Dispatch for ${dispatchPreview?.agentName ?? ""}`} onClose={() => setDispatchPreview(null)}>
        {dispatchPreview && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {dispatchPreview.orders.length} orders · stock was already deducted when these were billed; totals below
            </p>
            <ul className="max-h-80 space-y-1.5 overflow-y-auto border-y border-border py-2 text-sm">
              {dispatchPreviewTotals.map((s) => (
                <li key={s.productId} className="flex justify-between gap-2">
                  <span className="min-w-0 truncate">{s.productName}</span>
                  <span className="shrink-0 tabular-nums font-semibold">{s.quantity}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2 text-sm font-bold uppercase">
              <span>Total items</span>
              <span className="shrink-0 tabular-nums">{dispatchPreviewTotals.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                className="btn btn-secondary h-12 text-base"
                disabled={bulkDispatchingKey === dispatchPreview.key}
                onClick={() => setDispatchPreview(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary h-12 text-base"
                disabled={bulkDispatchingKey === dispatchPreview.key}
                onClick={() => void dispatchGroup(dispatchPreview)}
              >
                {bulkDispatchingKey === dispatchPreview.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
                Confirm & dispatch
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

interface EditLine {
  productId: string;
  quantity: number;
  hasScheme: boolean;
}

export function EditOrderForm({
  order,
  data,
  onDone,
}: {
  order: OrderDTO;
  data: DashboardData;
  onDone: (message: string) => Promise<void>;
}) {
  const [outletId, setOutletId] = useState(order.outletId);
  const [lines, setLines] = useState<EditLine[]>(
    order.items.map((i) => ({ productId: i.productId, quantity: i.quantity, hasScheme: i.hasScheme })),
  );
  const [addProductId, setAddProductId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const productById = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
  const total = round2(
    lines.reduce((s, l) => {
      const p = productById.get(l.productId);
      const unitPrice = l.hasScheme && p?.schemePrice != null ? p.schemePrice : p?.unitPrice ?? 0;
      return s + lineAmount(unitPrice, l.quantity, p?.taxOnTop);
    }, 0),
  );
  const tooLow = total < order.paidAmount;

  const setQty = (productId: string, quantity: number) =>
    setLines((prev) => prev.map((l) => (l.productId === productId ? { ...l, quantity: Math.max(1, quantity) } : l)));
  const toggleLineScheme = (productId: string) =>
    setLines((prev) => prev.map((l) => (l.productId === productId ? { ...l, hasScheme: !l.hasScheme } : l)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateOrder(order.id, { outletId, items: lines });
      await onDone(`${orderLabel(order)} updated`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update order");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="edit-outlet">Outlet</label>
        <Combobox
          id="edit-outlet"
          value={outletId}
          onChange={setOutletId}
          ariaLabel="Outlet"
          options={data.outlets.map((o) => ({ value: o.id, label: o.name }))}
        />
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {lines.map((l) => {
          const p = productById.get(l.productId);
          const schemeAvailable = p?.schemePrice != null;
          return (
            <li key={l.productId} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{p?.name ?? l.productId}</span>
              <button
                type="button"
                role="switch"
                aria-checked={l.hasScheme}
                disabled={!l.hasScheme && !schemeAvailable}
                title={schemeAvailable ? undefined : "No scheme price set for this product"}
                onClick={() => toggleLineScheme(l.productId)}
                className="flex shrink-0 items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className={`relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors ${
                    l.hasScheme ? "bg-[#2fd0c0]" : "bg-border"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${
                      l.hasScheme ? "translate-x-[14px]" : "translate-x-0.5"
                    }`}
                  />
                </span>
                <span className="text-[11px] font-medium text-muted-foreground">Scheme</span>
              </button>
              <button type="button" className="rounded p-1 hover:bg-secondary" onClick={() => setQty(l.productId, l.quantity - 1)} aria-label="Decrease">
                <Minus className="h-4 w-4" />
              </button>
              <input
                type="number"
                min={1}
                className="input w-16 px-2 py-1 text-center"
                value={l.quantity}
                onChange={(e) => setQty(l.productId, Number.parseInt(e.target.value, 10) || 1)}
                aria-label={`Quantity of ${p?.name ?? "item"}`}
              />
              <button type="button" className="rounded p-1 hover:bg-secondary" onClick={() => setQty(l.productId, l.quantity + 1)} aria-label="Increase">
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="rounded p-1 text-muted-foreground hover:bg-danger hover:text-danger-foreground disabled:opacity-30"
                disabled={lines.length === 1}
                onClick={() => setLines((prev) => prev.filter((x) => x.productId !== l.productId))}
                aria-label="Remove item"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          );
        })}
      </ul>

      <div className="flex gap-2">
        <Combobox
          className="flex-1"
          value={addProductId}
          onChange={setAddProductId}
          placeholder="Add a product…"
          ariaLabel="Add product"
          options={data.products
            .filter((p) => !lines.some((l) => l.productId === p.id))
            .map((p) => ({ value: p.id, label: p.name }))}
        />
        <button
          type="button"
          className="btn btn-secondary"
          disabled={!addProductId}
          onClick={() => {
            setLines((prev) => [...prev, { productId: addProductId, quantity: 1, hasScheme: false }]);
            setAddProductId("");
          }}
        >
          <Plus className="h-4 w-4" /> Add
        </button>
      </div>

      <div className="flex justify-between rounded-lg bg-secondary px-3 py-2 text-sm">
        <span className="text-muted-foreground">New total</span>
        <span className="font-semibold tabular-nums">{formatMoney(total)}</span>
      </div>
      {tooLow && <Alert kind="warning">The new total is less than the {formatMoney(order.paidAmount)} already paid.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}

      <button type="submit" className="btn btn-primary w-full" disabled={busy || tooLow}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-4 w-4" />}
        Save changes
      </button>
    </form>
  );
}

/**
 * For a bill already written in the bill book / Target: the number and amount are copied in by hand.
 * The order is flagged "billed outside the app" and no GST invoice or e-invoice is made for it here.
 * The amount becomes the order total payments are collected against.
 */
function BillOutsideForm({ order, onDone }: { order: OrderDTO; onDone: (message: string) => Promise<void> }) {
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [amount, setAmount] = useState(String(order.totalAmount));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amountNum = Number.parseFloat(amount);
  const tooLow = Number.isFinite(amountNum) && amountNum < order.paidAmount;
  const valid = invoiceNumber.trim().length > 0 && Number.isFinite(amountNum) && amountNum > 0 && !tooLow;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await api.billOrder(order.id, { invoiceNumber: invoiceNumber.trim(), amount: amountNum });
      await onDone(`Bill #${invoiceNumber.trim()} recorded for ${formatMoney(amountNum)} (billed outside the app) — ready to dispatch`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to bill order");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="rounded-lg bg-secondary px-3 py-2 text-sm">
        <p className="font-medium">{order.outletName}</p>
        <p className="text-muted-foreground">{formatMoney(order.totalAmount)} · {order.items.length} item{order.items.length === 1 ? "" : "s"}</p>
      </div>
      <Alert kind="warning">Recorded and flagged as billed outside the app. No GST invoice or e-invoice is made for it here.</Alert>
      <div>
        <label className="label" htmlFor="out-bill-number">Bill number</label>
        <input id="out-bill-number" className="input" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="e.g. SAC 1042" autoFocus />
        <p className="mt-1 text-xs text-muted-foreground">Copy this from the physical bill book — it can't be changed later.</p>
      </div>
      <div>
        <label className="label" htmlFor="out-bill-amount">Bill amount</label>
        <input id="out-bill-amount" type="number" inputMode="decimal" min={0} step="0.01" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <p className="mt-1 text-xs text-muted-foreground">Copy this from the bill too — it becomes the order total payments are collected against.</p>
      </div>
      {tooLow && <Alert kind="warning">That's less than the {formatMoney(order.paidAmount)} already paid on this order.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      <button type="submit" className="btn btn-primary w-full" disabled={busy || !valid}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCheck className="h-4 w-4" />}
        Save bill
      </button>
    </form>
  );
}
