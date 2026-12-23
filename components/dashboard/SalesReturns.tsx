"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import type { CreditNoteDTO, CreditNoteInput, CreditPreviewDTO, OutletReturnableDTO, ReturnableDTO } from "@/lib/types";
import { formatMoney } from "@/lib/money";
import { api } from "./api-client";
import { Alert, EmptyState, formatDate, Skeleton } from "./ui";
import { Chip, PageHead, Segmented } from "./billing-ui";
import { billKey } from "@/lib/bill-search";
import { useOrderSearch } from "./useOrderSearch";
import type { DashboardData } from "./Dashboard";

const REASONS = ["Damaged", "Expired", "Wrong item", "Unsold"] as const;
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

/** One product with its − / + and typed quantity, never past what is left. */
function QtyRow({ name, detail, value, left, onChange }: { name: string; detail: string; value: number; left: number; onChange: (v: number) => void }) {
  return (
    <div className="card space-y-2 p-4">
      <div><b>{name}</b><div className="text-xs text-muted-foreground">{detail}</div></div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-secondary h-11 w-11 text-lg" aria-label={`Return one less ${name}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>−</button>
        <input className="input w-24 text-center" inputMode="numeric" aria-label={`Quantity of ${name} returned`} value={value || ""} placeholder="0" disabled={left === 0} onChange={(e) => onChange(Number(e.target.value))} />
        <button type="button" className="btn btn-secondary h-11 w-11 text-lg" aria-label={`Return one more ${name}`} disabled={value >= left} onClick={() => onChange(value + 1)}>+</button>
        <span className="ml-auto text-xs text-muted-foreground">of {left}</span>
      </div>
    </div>
  );
}

/** Billing mode → Returns: pick a bill, or a shop to return across its bills, say what came back, check the new balance, make the credit note. */
export default function SalesReturns({ data, onSaved }: { data: DashboardData; onSaved: () => Promise<void> }) {
  const [notes, setNotes] = useState<CreditNoteDTO[] | null>(null);
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState<"bill" | "shop">("bill");
  const [bill, setBill] = useState<ReturnableDTO | null>(null);
  const [shop, setShop] = useState<OutletReturnableDTO | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState<string>(REASONS[0]);
  const [restock, setRestock] = useState(true);
  const [preview, setPreview] = useState<CreditPreviewDTO | null>(null);
  const [made, setMade] = useState<CreditNoteDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => api.creditNotes().then(setNotes).catch((e) => { setNotes([]); setErr(message(e)); });
  useEffect(() => { void load(); }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(message(e)); }
    setBusy(false);
  }

  const { orders: searchable, searching, failed: searchFailed } = useOrderSearch(data.orders, search);
  const bills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return searchable
      .filter((o) => o.invoiceNumber && o.invoiceNumber !== o.id && (o.fulfilmentStatus === "BILLED" || o.fulfilmentStatus === "DISPATCHED"))
      .filter((o) => !q || o.outletName.toLowerCase().includes(q) || (!!billKey(q) && billKey(o.invoiceNumber ?? "").includes(billKey(q))))
      .sort((a, b) => (b.billedAt ?? "").localeCompare(a.billedAt ?? ""))
      .slice(0, q ? 20 : 5);
  }, [searchable, search]);

  const shops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? data.outlets.filter((o) => o.name.toLowerCase().includes(q)).slice(0, 20) : [];
  }, [data.outlets, search]);

  const reset = () => { setBill(null); setShop(null); setPreview(null); setMade(null); setQty({}); setReason(REASONS[0]); setRestock(true); setErr(null); setSearch(""); };
  const picked = Object.entries(qty).filter(([, q]) => q > 0);
  const input = (): CreditNoteInput => shop
    ? { outletId: shop.outletId, items: picked.map(([productId, quantity]) => ({ productId, quantity })), reason, restock }
    : { invoiceId: bill!.invoiceId, items: picked.map(([invoiceItemId, quantity]) => ({ invoiceItemId, quantity })), reason, restock };
  const set = (id: string, v: number, max: number) => setQty((c) => ({ ...c, [id]: Math.max(0, Math.min(max, Math.floor(v) || 0)) }));

  const row = (n: CreditNoteDTO) => (
    <div key={n.id} className="space-y-2 px-4 py-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono font-bold">{n.number}</div>
          <div className="break-words font-semibold">{n.outletName}</div>
          <div className="text-[11px] text-muted-foreground">{formatDate(n.noteDate)} · against {n.invoiceNumber} · {n.reason}{n.restocked ? "" : " · not restocked"}</div>
          <div className="break-words text-[11px] text-muted-foreground">{n.summary}</div>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-bold tabular-nums">{formatMoney(n.totalAmount)}</div>
          {n.gstin && <Chip tone={n.irnStatus === "GENERATED" ? (n.irnTest ? "warn" : "good") : n.irnStatus === "FAILED" ? "bad" : "warn"}>{n.irnStatus === "GENERATED" ? (n.irnTest ? "Test IRN" : "IRN done") : n.irnStatus === "FAILED" ? "IRN refused" : n.irnStatus === "UNKNOWN" ? "IRN: check" : "IRN pending"}</Chip>}
        </div>
      </div>
      {n.irnError && <p className="text-xs text-danger-foreground">{n.irnError}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn btn-secondary h-10 flex-1 text-xs" disabled={busy} onClick={() => void run(() => api.creditNotePdf(n.id))}><Download className="h-4 w-4" /> PDF</button>
        <button type="button" className="btn btn-secondary h-10 flex-1 text-xs" disabled={busy} onClick={() => void run(() => api.printCreditNote(n.id))}><Printer className="h-4 w-4" /> Print</button>
        {n.gstin && <button type="button" className="btn btn-secondary h-10 flex-1 text-xs" disabled={busy} onClick={() => void run(() => api.creditNoteJson(n.id))}>JSON</button>}
        {n.gstin && (n.irnStatus !== "GENERATED" || n.irnTest) && (
          <button type="button" className="btn btn-primary h-10 flex-1 text-xs" disabled={busy} onClick={() => void run(async () => {
            const next = await api.creditNoteIrn(n.id);
            if (made?.id === next.id) setMade(next);
            await load();
          })}>Generate IRN</button>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <PageHead title="Sales returns" sub="Goods a shop sends back. Makes a credit note and lowers what they owe." />
      {err && <Alert kind="error">{err}</Alert>}

      {made ? (
        <div className="space-y-3">
          <Alert kind="success">Credit note {made.number} made for {formatMoney(made.totalAmount)}.</Alert>
          <div className="card">{row(made)}</div>
          <button type="button" className="btn btn-secondary h-11 w-full" onClick={reset}>Done</button>
        </div>
      ) : (bill || shop) && preview ? (
        <div className="space-y-3">
          <div className="card space-y-2 p-5 text-sm">
            <h3 className="text-lg font-semibold">{preview.number} · check and confirm</h3>
            {([["Taxable value", preview.taxable], ["GST", preview.tax], ["Round off", preview.roundOff]] as const).map(([l, v]) => (
              <div key={l} className="flex justify-between gap-3"><span className="text-muted-foreground">{l}</span><span className="tabular-nums">{formatMoney(v)}</span></div>
            ))}
            <div className="flex justify-between gap-3 text-base font-bold"><span>Credit note total</span><span className="tabular-nums">{formatMoney(preview.total)}</span></div>
            {preview.lines.some((l) => l.outside) && <p className="text-xs text-muted-foreground">Bills made outside the app have no GST saved here, so theirs is worked out on today&apos;s MRP and GST rate.</p>}
          </div>
          {shop && (
            <div className="card space-y-2 p-5 text-sm">
              <h4 className="font-semibold">Taken from these bills</h4>
              {preview.lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <span className="min-w-0"><span className="block font-mono font-bold">{l.invoiceNumber}</span><span className="block break-words text-xs text-muted-foreground">{l.quantity} × {l.name} at {formatMoney(l.unitPrice)}{l.outside ? " · outside app" : ""}</span></span>
                  <span className="shrink-0 tabular-nums">{formatMoney(l.amount)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="card space-y-2 p-5 text-sm">
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">{bill ? `${bill.invoiceNumber} balance now` : "Open bills now"}</span><span className="tabular-nums">{formatMoney(preview.balanceBefore)}</span></div>
            <div className="flex justify-between gap-3 font-bold"><span>Balance after</span><span className="tabular-nums">{formatMoney(preview.balanceAfter)}</span></div>
            {preview.others.map((o, i) => <div key={i} className="flex justify-between gap-3"><span className="text-muted-foreground">{bill ? "Also off" : "Off"} {o.invoiceNumber}</span><span className="tabular-nums">{formatMoney(o.applied)}</span></div>)}
            {preview.creditBalance > 0 && <div className="flex justify-between gap-3"><span className="text-muted-foreground">Left as outlet credit</span><span className="tabular-nums">{formatMoney(preview.creditBalance)}</span></div>}
            <p className="text-xs text-muted-foreground">{restock ? "The returned units go back into stock." : "Stock is not changed."} A credit note can&apos;t be deleted once made.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary h-11 flex-1" disabled={busy} onClick={() => setPreview(null)}>Back</button>
            <button type="button" className="btn btn-primary h-11 flex-1" disabled={busy} onClick={() => void run(async () => {
              setMade(await api.createCreditNote(input()));
              await Promise.all([load(), onSaved()]);
            })}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Create credit note</button>
          </div>
        </div>
      ) : bill || shop ? (
        <div className="space-y-3">
          <button type="button" className="btn btn-secondary h-10 text-xs" onClick={reset}><ArrowLeft className="h-4 w-4" /> {bill ? "Other bill" : "Other shop"}</button>
          {bill && <div className="text-sm"><b>{bill.invoiceNumber} · {bill.outletName}</b><div className="text-xs text-muted-foreground">Bill {formatMoney(bill.totalAmount)} · owes {formatMoney(bill.balanceDue)}{bill.existing.length ? ` · already returned on ${bill.existing.join(", ")}` : ""}</div></div>}
          {shop && (
            <div className="text-sm">
              <b>{shop.outletName}</b>
              <div className="text-xs text-muted-foreground">{shop.bills} bill{shop.bills === 1 ? "" : "s"}{shop.outside ? ` (${shop.outside} made outside the app)` : ""} · owes {formatMoney(shop.balanceDue)} on open bills</div>
              <div className="text-xs text-muted-foreground">Credited at the price billed, newest bill first.{shop.skipped ? ` ${shop.skipped} older order${shop.skipped === 1 ? " is" : "s are"} not counted (no bill number, or for another state).` : ""}</div>
            </div>
          )}
          {bill?.items.map((i) => (
            <QtyRow key={i.invoiceItemId} name={i.name} value={qty[i.invoiceItemId] ?? 0} left={i.quantity - i.returned} onChange={(v) => set(i.invoiceItemId, v, i.quantity - i.returned)}
              detail={`Sold ${i.quantity} at ${formatMoney(i.unitPrice)} · GST ${i.gstRate}%${i.returned ? ` · ${i.returned} already returned` : ""}`} />
          ))}
          {shop?.products.map((p) => (
            <QtyRow key={p.productId} name={p.name} value={qty[p.productId] ?? 0} left={p.quantity - p.returned} onChange={(v) => set(p.productId, v, p.quantity - p.returned)}
              detail={`Sold ${p.quantity} on ${p.bills} bill${p.bills === 1 ? "" : "s"} at ${formatMoney(p.minPrice)}${p.maxPrice > p.minPrice ? ` to ${formatMoney(p.maxPrice)}` : ""}${p.returned ? ` · ${p.returned} already returned` : ""}`} />
          ))}
          {shop && shop.products.length === 0 ? <EmptyState>No bill for this shop yet.</EmptyState> : <>
          <div className="card space-y-3 p-4">
            <div className="text-xs text-muted-foreground">Reason</div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Reason">
              {REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} className={`btn h-10 px-3 text-xs ${reason === r ? "btn-primary" : "btn-secondary"}`} onClick={() => setReason(r)}>{r}</button>)}
            </div>
            <label className="flex min-h-[44px] items-center justify-between gap-3 text-sm">Put these back into stock<input type="checkbox" role="switch" checked={restock} onChange={(e) => setRestock(e.target.checked)} /></label>
          </div>
          <button type="button" className="btn btn-primary h-11 w-full" disabled={busy || picked.length === 0} onClick={() => void run(async () => { setPreview(await api.previewCreditNote(input())); })}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Review credit
          </button>
          </>}
        </div>
      ) : (
        <>
          <div className="card space-y-3 p-4">
            <Segmented label="Return against" value={from} options={[{ id: "bill", label: "One bill" }, { id: "shop", label: "All bills of a shop" }]} onChange={(v) => { setFrom(v); setSearch(""); setErr(null); }} />
            <label className="label" htmlFor="ret-find">{from === "bill" ? "Find the bill to return against" : "Find the shop"}</label>
            <input id="ret-find" className="input" placeholder={from === "bill" ? "Invoice number or outlet name" : "Outlet name"} value={search} onChange={(e) => setSearch(e.target.value)} />
            {from === "shop" ? (
            <div className="divide-y divide-border">
              {shops.map((o) => (
                <button key={o.id} type="button" disabled={busy} className="focus-ring flex min-h-[52px] w-full items-center justify-between gap-3 py-2 text-left text-sm" onClick={() => void run(async () => { setShop(await api.outletReturnable(o.id)); })}>
                  <span className="min-w-0 break-words font-semibold">{o.name}</span>
                  {o.routeName && <span className="shrink-0 text-[11px] text-muted-foreground">{o.routeName}</span>}
                </button>
              ))}
              {shops.length === 0 && <EmptyState>{search.trim() ? "No outlet with that name." : "Type the shop's name to see everything it bought."}</EmptyState>}
            </div>
            ) : (
            <div className="divide-y divide-border">
              {bills.map((o) => (
                <button key={o.id} type="button" disabled={busy} className="focus-ring flex min-h-[52px] w-full items-center justify-between gap-3 py-2 text-left text-sm" onClick={() => void run(async () => { setBill(await api.returnable(o.id)); })}>
                  <span className="min-w-0"><span className="block font-mono font-bold">{o.invoiceNumber}</span><span className="block break-words">{o.outletName}</span></span>
                  <span className="shrink-0 text-right"><span className="block font-bold tabular-nums">{formatMoney(o.totalAmount)}</span><span className="block text-[11px] text-muted-foreground">owes {formatMoney(o.balanceDue)}</span></span>
                </button>
              ))}
              {searchFailed && <Alert kind="warning">Could not check older bills. Only the latest orders were searched.</Alert>}
              {bills.length === 0 && <EmptyState>{searching ? "Searching older bills…" : "No bill found."}</EmptyState>}
            </div>
            )}
          </div>
          <div className="card divide-y divide-border">
            <h3 className="px-4 py-3 text-lg font-semibold">Credit notes</h3>
            {notes === null ? <Skeleton rows={3} /> : notes.length === 0 ? <EmptyState>None yet. The first will be MTC-3.</EmptyState> : notes.map(row)}
          </div>
        </>
      )}
    </div>
  );
}
