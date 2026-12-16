"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, HandCoins, Search } from "lucide-react";
import type { AuthUser, OutletCreditDTO } from "@/lib/types";
import { formatMoney, round2 } from "@/lib/money";
import { api } from "./api-client";
import { Alert, DaysOutstandingBadge, EmptyState, Modal, PAGE_SIZE, Pagination, formatDate, usePagination, Skeleton } from "./ui";
import { Combobox } from "./Combobox";
import { CollectPaymentForm } from "./payment-form";
import { LedgerTable } from "./OutletLedgers";

const UNASSIGNED = "__unassigned__";

/**
 * "Who owes money", built on /api/outlets/credit instead of the admin-only /api/reports, so
 * it never carries company-wide totals or staff performance. No edit/hide/delete/manage-routes
 * here either — those stay admin-only in Outlet Ledgers; this view otherwise mirrors that
 * one's table (Total Billed/Paid columns, expandable invoice + ledger breakdown).
 * - Stock incharge: every outlet in credit, can filter by field agent, and can collect a
 *   payment (which they can already do from the Payments tab too).
 * - Field agent: view-only, scoped server-side to their own outlets — no collect action,
 *   no agent filter (there's only ever one agent's worth of rows to look at).
 */
export default function OutletsInCreditView({ user }: { user: AuthUser }) {
  const [rows, setRows] = useState<OutletCreditDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [collecting, setCollecting] = useState<OutletCreditDTO | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const canCollect = user.role !== "agent";

  const load = useCallback(async () => {
    try {
      setRows(await api.outletsInCredit());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load outlets in credit");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const agentOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const r of rows ?? []) {
      if (r.agentId) byId.set(r.agentId, r.agentName ?? r.agentId);
    }
    return [...byId.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  // Per-agent outstanding totals — stock only, same "no point for an agent who only ever
  // sees their own outlets" reasoning as hiding the filter above.
  const agentTotals = useMemo(() => {
    if (!canCollect) return [];
    const byAgent = new Map<string, { id: string; name: string; balance: number; outlets: number }>();
    for (const r of rows ?? []) {
      const key = r.agentId ?? UNASSIGNED;
      const row = byAgent.get(key) ?? { id: key, name: r.agentId ? (r.agentName ?? r.agentId) : "Unassigned", balance: 0, outlets: 0 };
      row.balance = round2(row.balance + r.balance);
      row.outlets += 1;
      byAgent.set(key, row);
    }
    return [...byAgent.values()].sort((a, b) => b.balance - a.balance);
  }, [rows, canCollect]);

  const q = search.trim().toLowerCase();
  // One line per open credit invoice, never clubbed into one line per outlet (oldest invoice first within
  // an outlet, outlets by highest days of credit as the server returns them).
  const filtered = (rows ?? [])
    .filter((r) => {
      if (agentFilter === UNASSIGNED) return !r.agentId;
      if (agentFilter) return r.agentId === agentFilter;
      return true;
    })
    // Bounce charges / corrections get their own line, so an outlet's lines add up to its balance.
    .flatMap((r) => [
      ...r.openInvoices.map((inv) => ({ outlet: r, inv: inv as (typeof r.openInvoices)[number] | null })),
      ...(r.adjustmentTotal ? [{ outlet: r, inv: null }] : []),
    ])
    .filter(({ outlet: r, inv }) => !q || r.outletName.toLowerCase().includes(q) || r.phone.includes(q) || (inv?.invoiceNumber ?? "").toLowerCase().includes(q));
  const page = usePagination(filtered);

  return (
    <div className="space-y-4">
      {flash && <Alert kind="success">{flash}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative basis-full sm:flex-1 sm:basis-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            className="input pl-9"
            placeholder="Search by outlet, phone or invoice no…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {canCollect && agentOptions.length > 0 && (
          <Combobox
            className="min-w-[calc(50%-0.25rem)] flex-1 sm:w-44 sm:min-w-0 sm:flex-none"
            value={agentFilter}
            onChange={setAgentFilter}
            ariaLabel="Filter by field agent"
            placeholder="All field agents"
            options={[{ value: "", label: "All field agents" }, { value: UNASSIGNED, label: "Unassigned" }, ...agentOptions]}
          />
        )}
      </div>

      {agentTotals.length > 0 && (
        <div className="space-y-2">
          <p className="label mb-0">Outstanding by field agent</p>
          <div className="flex flex-wrap gap-2">
            {agentTotals.map((a) => {
              const active = agentFilter === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAgentFilter(active ? "" : a.id)}
                  className={`card flex items-center gap-3 px-4 py-2.5 text-left transition hover:-translate-y-0.5 ${
                    active ? "border-primary ring-2 ring-primary/30" : ""
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{a.name}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {a.outlets} outlet{a.outlets === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className="font-semibold tabular-nums text-warning-foreground">{formatMoney(a.balance)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        {!rows ? (
          <Skeleton rows={6} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border">
              <thead className="bg-secondary">
                <tr>
                  <th className="th w-8" />
                  <th className="th">Outlet</th>
                  <th className="th">Route</th>
                  <th className="th">Invoice</th>
                  <th className="th">Date</th>
                  <th className="th text-right">Invoice Amount</th>
                  <th className="th text-right">Paid</th>
                  <th className="th text-right">Balance</th>
                  <th className="th text-right">Days of Credit</th>
                  {canCollect && <th className="th text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {page.pageItems.map(({ outlet: r, inv }) => {
                  const rowKey = inv?.id ?? `adj-${r.outletId}`;
                  const isOpen = expanded === rowKey;
                  const balance = inv ? inv.balanceDue : (r.adjustmentTotal ?? 0);
                  const total = inv ? (inv.totalAmount ?? inv.balanceDue) : balance;
                  return (
                    <Fragment key={rowKey}>
                      <tr className="hover:bg-secondary">
                        <td className="td">
                          <button
                            onClick={() => setExpanded(isOpen ? null : rowKey)}
                            className="rounded p-1 text-muted-foreground hover:bg-secondary"
                            aria-label={isOpen ? "Hide ledger" : "Show outlet ledger"}
                          >
                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        </td>
                        <td className="td">
                          <p className="font-medium">{r.outletName}</p>
                          <p className="text-xs text-muted-foreground">{r.phone}</p>
                        </td>
                        <td className="td text-muted-foreground">{r.routeName ?? "—"}</td>
                        <td className="td font-medium">{inv ? (inv.invoiceNumber ?? "Unbilled") : "Charges / corrections"}</td>
                        <td className="td text-muted-foreground">{inv ? formatDate(inv.createdAt) : "—"}</td>
                        <td className="td text-right tabular-nums">{formatMoney(total)}</td>
                        <td className="td text-right tabular-nums text-success-foreground">{inv ? formatMoney(round2(total - inv.balanceDue)) : "—"}</td>
                        <td className="td text-right font-semibold tabular-nums text-warning-foreground">{formatMoney(balance)}</td>
                        <td className="td text-right">
                          {inv ? <DaysOutstandingBadge days={inv.daysOutstanding} /> : "—"}
                        </td>
                        {canCollect && (
                          <td className="td text-right">
                            {inv && <button
                              className="btn btn-primary px-3 py-1.5"
                              onClick={() => {
                                setFlash(null);
                                setCollecting(r);
                              }}
                            >
                              <HandCoins className="h-4 w-4" />
                              <span className="hidden md:inline">Collect Payment</span>
                            </button>}
                          </td>
                        )}
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={canCollect ? 10 : 9} className="space-y-3 bg-secondary px-4 py-3">
                            <LedgerTable ledger={r} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows && filtered.length === 0 && (
          <EmptyState>{rows.length === 0 ? "No outlets currently have an outstanding balance." : "No credit invoices match your search."}</EmptyState>
        )}
        <Pagination page={page.page} totalPages={page.totalPages} totalItems={page.totalItems} pageSize={PAGE_SIZE} onPageChange={page.setPage} />
      </div>

      <Modal open={!!collecting} title={`Collect payment — ${collecting?.outletName ?? ""}`} onClose={() => setCollecting(null)}>
        {collecting && (
          <CollectPaymentForm
            key={collecting.outletId}
            target={{ outletId: collecting.outletId, outletName: collecting.outletName, balance: round2(collecting.openInvoices.reduce((s, i) => s + i.balanceDue, 0)), openInvoices: collecting.openInvoices }}
            user={user}
            onDone={async (message) => {
              setCollecting(null);
              setFlash(message);
              await load();
            }}
          />
        )}
      </Modal>
    </div>
  );
}
