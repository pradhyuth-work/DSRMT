"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Boxes, CheckCircle2, Clock, IndianRupee, Loader2 } from "lucide-react";
import type { AgentBalanceDTO, AgentLedgerEntryDTO, AuthUser } from "@/lib/types";
import { formatMoney, round2 } from "@/lib/money";
import { api } from "./api-client";
import { Alert, DaysOutstandingBadge, EmptyState, PAGE_SIZE, Pagination, StatCard, formatDate, usePagination, Skeleton } from "./ui";
import { Combobox } from "./Combobox";

const issueDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * What each field agent owes for stock issued to them. Admin and stock incharge pick an agent,
 * see the units in hand and the ledger, and record cash received (admin can also write off).
 * A field agent sees only their own account, read-only. Same chips / stat cards / tables as
 * Outlets in Credit.
 */
export default function AgentBalancesView({ user, onSaved }: { user: AuthUser; onSaved: () => Promise<void> }) {
  const isAgent = user.role === "agent";
  const [agents, setAgents] = useState<AgentBalanceDTO[] | null>(null);
  const [selectedId, setSelectedId] = useState(isAgent ? user.id : "");
  const [ledger, setLedger] = useState<AgentLedgerEntryDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [method, setMethod] = useState<"PAID" | "WRITE_OFF">("PAID");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Free-amount payment: any number, not tied to items.
  const [payAmount, setPayAmount] = useState("");
  const [payNote, setPayNote] = useState("");
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [payDone, setPayDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAgents(await api.agentBalances());
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load balances");
    }
  }, []);

  const loadLedger = useCallback(async (id: string) => {
    if (!id) return setLedger(null);
    try {
      setLedger(await api.agentLedger(id));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load the ledger");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setLedger(null);
    void loadLedger(selectedId);
  }, [selectedId, loadLedger]);

  const withBalance = useMemo(() => (agents ?? []).filter((a) => a.balance !== 0 || a.unitsInHand > 0), [agents]);
  const selected = (agents ?? []).find((a) => a.agentId === selectedId) ?? null;
  const holding = selected?.holdings.find((h) => h.productId === productId) ?? null;

  const qty = Number.parseInt(quantity, 10);
  const validQty = Number.isInteger(qty) && qty > 0;
  const overHeld = !!holding && validQty && qty > holding.quantity;
  const previewAmount = holding && validQty && !overHeld ? round2((holding.value / holding.quantity) * qty) : null;

  const blockers = [
    !productId && "Select a product",
    productId && !validQty && "Enter a quantity",
    overHeld && `Agent holds only ${holding?.quantity}`,
    method === "WRITE_OFF" && reason.trim().length < 3 && "Give a reason for the write-off",
  ].filter((b): b is string => Boolean(b));

  async function settle(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || blockers.length) return;
    setSubmitting(true);
    setError(null);
    setDone(null);
    try {
      const res = await api.settleAgent(selected.agentId, {
        productId,
        quantity: qty,
        method,
        reason: method === "WRITE_OFF" ? reason.trim() : undefined,
      });
      setDone(`${method === "PAID" ? "Received" : "Written off"} ${formatMoney(res.amount)}. Balance is now ${formatMoney(res.balance)}.`);
      setProductId("");
      setQuantity("1");
      setReason("");
      await Promise.all([load(), loadLedger(selected.agentId), onSaved()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record");
    } finally {
      setSubmitting(false);
    }
  }

  const payValue = Number(payAmount);
  const payValid = payAmount.trim() !== "" && Number.isFinite(payValue) && payValue > 0;

  async function recordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !payValid) return;
    setPaying(true);
    setPayError(null);
    setPayDone(null);
    try {
      const res = await api.recordAgentPayment(selected.agentId, { amount: payValue, note: payNote.trim() || undefined });
      setPayDone(`Received ${formatMoney(res.amount)}. Balance is now ${formatMoney(res.balance)}.`);
      setPayAmount("");
      setPayNote("");
      await Promise.all([load(), loadLedger(selected.agentId), onSaved()]);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setPaying(false);
    }
  }

  const page = usePagination([...(ledger ?? [])].reverse());

  if (!agents) {
    return loadError ? (
      <Alert kind="error">{loadError}</Alert>
    ) : (
      <Skeleton rows={6} />
    );
  }

  return (
    <div className="space-y-6">
      {loadError && <Alert kind="error">{loadError}</Alert>}

      {!isAgent && (
        <div className="space-y-2">
          <p className="label mb-0">Field agents</p>
          {withBalance.length === 0 ? (
            <div className="card">
              <EmptyState>No field agent owes anything for issued stock.</EmptyState>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {withBalance.map((a) => {
                const active = selectedId === a.agentId;
                return (
                  <button
                    key={a.agentId}
                    type="button"
                    onClick={() => setSelectedId(active ? "" : a.agentId)}
                    className={`card flex items-center gap-3 px-4 py-2.5 text-left transition hover:-translate-y-0.5 ${
                      active ? "border-primary ring-2 ring-primary/30" : ""
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{a.agentName}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        {a.unitsInHand} unit{a.unitsInHand === 1 ? "" : "s"}
                      </span>
                    </span>
                    <span className="font-semibold tabular-nums text-warning-foreground">{formatMoney(a.balance)}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="max-w-sm">
            <Combobox
              value={selectedId}
              onChange={setSelectedId}
              placeholder="Or search for an agent…"
              ariaLabel="Field agent"
              options={[{ value: "", label: "— None —" }, ...agents.map((a) => ({ value: a.agentId, label: a.agentName }))]}
            />
          </div>
        </div>
      )}

      {selected && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label={selected.balance < 0 ? "Paid in advance" : "Owes"} value={formatMoney(Math.abs(selected.balance))} icon={IndianRupee} tone="gold" />
            <StatCard label="Units in hand" value={String(selected.unitsInHand)} icon={Boxes} tone="teal" />
            <StatCard
              label="Oldest issue"
              value={selected.oldestDays === null ? "—" : `${selected.oldestDays} day${selected.oldestDays === 1 ? "" : "s"}`}
              icon={Clock}
              tone={selected.oldestDays !== null && selected.oldestDays > 30 ? "rose" : "lime"}
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="card overflow-hidden lg:col-span-2">
              <div className="border-b border-border px-5 py-3">
                <h2 className="font-semibold">Holding now</h2>
              </div>
              {selected.holdings.length === 0 ? (
                <EmptyState>Nothing outstanding.</EmptyState>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-border">
                    <thead className="bg-secondary">
                      <tr>
                        <th className="th">Product</th>
                        <th className="th text-right">Units</th>
                        <th className="th text-right">Value</th>
                        <th className="th">Issued</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {/* One line per issue, so each age belongs to exactly the units beside it. */}
                      {selected.holdings.flatMap((h) => h.lots.map((l) => (
                        <tr key={`${h.productId}-${l.issueId}`} className="hover:bg-secondary">
                          <td className="td font-medium">{h.productName}</td>
                          <td className="td text-right tabular-nums">{l.quantity}</td>
                          <td className="td text-right font-semibold tabular-nums">{formatMoney(l.value)}</td>
                          <td className="td">
                            <DaysOutstandingBadge days={l.days} />
                            <span className="block text-[11px] text-muted-foreground">{issueDate(l.issuedAt)}</span>
                          </td>
                        </tr>
                      )))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {!isAgent && (
              <div className="space-y-6">
              <form onSubmit={recordPayment} className="card space-y-4 p-5">
                <h2 className="font-semibold">Record payment</h2>
                <p className="text-xs text-muted-foreground">Type any amount received. It is not worked out from items and does not clear any units.</p>
                <div>
                  <label className="label" htmlFor="pay-amount">Amount received (₹)</label>
                  <input
                    id="pay-amount"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    className="input"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="Any amount"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="pay-note">Note (optional)</label>
                  <input id="pay-note" className="input" value={payNote} onChange={(e) => setPayNote(e.target.value)} maxLength={200} placeholder="Cash, UPI, part payment…" />
                </div>
                {payValid && (
                  <div className="flex items-center justify-between rounded-lg bg-secondary px-3 py-2 text-sm">
                    <span className="text-muted-foreground">Balance after</span>
                    <span className="font-semibold tabular-nums">{formatMoney(round2(selected.balance - payValue))}</span>
                  </div>
                )}
                {payError && <Alert kind="error">{payError}</Alert>}
                {payDone && <Alert kind="success">{payDone}</Alert>}
                <button type="submit" className="btn btn-primary w-full" disabled={paying || !payValid}>
                  {paying ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Record payment
                </button>
              </form>
              <form onSubmit={settle} className="card space-y-4 p-5">
                <h2 className="font-semibold">Clear units</h2>
                <div>
                  <label className="label" htmlFor="settle-product">Product</label>
                  <Combobox
                    id="settle-product"
                    value={productId}
                    onChange={setProductId}
                    placeholder="Select product…"
                    ariaLabel="Product"
                    disabled={selected.holdings.length === 0}
                    options={selected.holdings.map((h) => ({
                      value: h.productId,
                      label: h.productName,
                      description: `${h.quantity} held · ${formatMoney(h.value)}`,
                    }))}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="settle-qty">Quantity</label>
                  <input
                    id="settle-qty"
                    type="number"
                    min={1}
                    step={1}
                    className="input"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="settle-method">How</label>
                  <select
                    id="settle-method"
                    className="input"
                    value={method}
                    onChange={(e) => setMethod(e.target.value as "PAID" | "WRITE_OFF")}
                  >
                    <option value="PAID">Paid in cash</option>
                    {user.role === "admin" && <option value="WRITE_OFF">Written off</option>}
                  </select>
                </div>
                {method === "WRITE_OFF" && (
                  <div>
                    <label className="label" htmlFor="settle-reason">Reason</label>
                    <input
                      id="settle-reason"
                      className="input"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      maxLength={200}
                      placeholder="Why is this being written off?"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between rounded-lg bg-secondary px-3 py-2 text-sm">
                  <span className="text-muted-foreground">{method === "PAID" ? "Cash to receive" : "Amount written off"}</span>
                  <span className="font-semibold tabular-nums">{previewAmount === null ? "—" : formatMoney(previewAmount)}</span>
                </div>
                {blockers.length > 0 && (
                  <ul className="space-y-0.5 text-xs text-muted-foreground">
                    {blockers.map((b) => <li key={b}>• {b}</li>)}
                  </ul>
                )}
                {error && <Alert kind="error">{error}</Alert>}
                {done && <Alert kind="success">{done}</Alert>}
                <button type="submit" className="btn btn-primary w-full" disabled={submitting || blockers.length > 0}>
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  {method === "PAID" ? "Clear units, paid" : "Write off"}
                </button>
              </form>
              </div>
            )}
          </div>

          <div className="card overflow-hidden">
            <div className="border-b border-border px-5 py-3">
              <h2 className="font-semibold">Ledger</h2>
            </div>
            {!ledger ? (
              <Skeleton rows={4} />
            ) : ledger.length === 0 ? (
              <EmptyState>No activity yet.</EmptyState>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-border">
                    <thead className="bg-secondary">
                      <tr>
                        <th className="th">Date</th>
                        <th className="th">Entry</th>
                        <th className="th">Product</th>
                        <th className="th text-right">Units</th>
                        <th className="th text-right">Issued</th>
                        <th className="th text-right">Cleared</th>
                        <th className="th text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {page.pageItems.map((l) => (
                        <tr key={l.id} className="hover:bg-secondary">
                          <td className="td whitespace-nowrap">{formatDate(l.date)}</td>
                          <td className="td">
                            {l.type === "ISSUE" ? l.ref : l.type === "PAYMENT" ? "Payment received" : l.type === "PAID" ? "Cash received" : "Written off"}
                            {l.note && <span className="block text-xs text-muted-foreground">{l.note}</span>}
                          </td>
                          <td className="td">{l.productName}</td>
                          <td className="td text-right tabular-nums">{l.type === "PAYMENT" ? "" : l.quantity}</td>
                          <td className="td text-right tabular-nums">{l.debit ? formatMoney(l.debit) : ""}</td>
                          <td className="td text-right tabular-nums">{l.credit ? formatMoney(l.credit) : ""}</td>
                          <td className="td text-right font-semibold tabular-nums">{formatMoney(l.balance)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination page={page.page} totalPages={page.totalPages} totalItems={page.totalItems} pageSize={PAGE_SIZE} onPageChange={page.setPage} />
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
