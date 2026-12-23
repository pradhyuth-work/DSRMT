"use client";

import { useMemo, useState } from "react";
import { AlarmClock, FileText, PackageX, Truck, type LucideIcon } from "lucide-react";
import type { FulfilmentStatus } from "@/lib/types";
import { DAYS_CRITICAL_THRESHOLD, formatMoney } from "@/lib/money";
import { LOW_COVER_DAYS, coverText, overdue, runningOut, waiting } from "@/lib/today";
import type { DashboardData } from "./Dashboard";

const waited = (days: number) => (days === 0 ? "all from today" : `oldest ${days} day${days === 1 ? "" : "s"}`);

/** What needs doing now, each tile opening the screen where it gets done. */
export default function TodayStrip({
  data,
  onOrders,
  onOpen,
}: {
  data: DashboardData;
  onOrders: (status: FulfilmentStatus) => void;
  onOpen: (tab: "credit" | "inventory") => void;
}) {
  const t = useMemo(
    () => ({
      bill: waiting(data.orders, "PENDING"),
      dispatch: waiting(data.orders, "BILLED"),
      low: runningOut(data.products, data.orders),
      late: data.reports ? overdue(data.reports.outletLedgers) : null,
    }),
    [data],
  );
  const [showLow, setShowLow] = useState(false);
  const first = t.low[0];
  const tiles: { key: string; icon: LucideIcon; label: string; value: string; sub: string; alert: boolean; go: () => void }[] = [
    { key: "bill", icon: FileText, label: "To bill", value: String(t.bill.count), sub: t.bill.count ? waited(t.bill.oldestDays) : "nothing waiting", alert: t.bill.oldestDays >= 2, go: () => onOrders("PENDING") },
    { key: "dispatch", icon: Truck, label: "To dispatch", value: String(t.dispatch.count), sub: t.dispatch.count ? waited(t.dispatch.oldestDays) : "nothing waiting", alert: t.dispatch.oldestDays >= 2, go: () => onOrders("BILLED") },
    {
      key: "low",
      icon: PackageX,
      label: "Running out",
      value: String(t.low.length),
      sub: first ? `${first.name}: ${coverText(first)}` : `all last over ${LOW_COVER_DAYS} days`,
      alert: t.low.length > 0,
      go: () => (t.low.length ? setShowLow((v) => !v) : onOpen("inventory")),
    },
    ...(t.late
      ? [{ key: "late", icon: AlarmClock, label: `Due over ${DAYS_CRITICAL_THRESHOLD} days`, value: formatMoney(t.late.amount).replace(/\.\d+$/, ""), sub: t.late.count ? `from ${t.late.count} outlet${t.late.count === 1 ? "" : "s"}` : "nothing late", alert: t.late.count > 0, go: () => onOpen("credit") }]
      : []),
  ];

  return (
    <section aria-label="To do now" className="card mb-4 overflow-hidden">
      <h2 className="border-b border-border px-4 py-2.5 text-sm font-bold">To do now</h2>
      <div className={`grid grid-cols-2 gap-px bg-border ${tiles.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        {tiles.map(({ key, icon: Icon, label, value, sub, alert, go }, i) => (
          <button
            key={key}
            type="button"
            onClick={go}
            aria-expanded={key === "low" && t.low.length > 0 ? showLow : undefined}
            className={`focus-ring min-w-0 bg-card px-4 py-3 text-left transition hover:bg-secondary active:bg-secondary ${tiles.length % 2 && i === tiles.length - 1 ? "col-span-2 lg:col-span-1" : ""}`}
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {label}
            </span>
            <span className="mt-1 block text-lg font-bold tabular-nums">{value}</span>
            <span className={`block break-words text-xs ${alert ? "font-semibold text-danger-foreground" : "text-muted-foreground"}`}>{sub}</span>
          </button>
        ))}
      </div>
      {showLow && t.low.length > 0 && (
        <div className="border-t border-border px-4 pb-3 pt-1">
          <ul className="divide-y divide-border text-sm">
            {t.low.map((r) => (
              <li key={r.productId} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0 break-words font-medium">{r.name}</span>
                <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {r.stock.toLocaleString("en-IN")} in stock, {coverText(r)}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-secondary mt-2 h-10 text-sm" onClick={() => onOpen("inventory")}>Open Stock</button>
        </div>
      )}
    </section>
  );
}
