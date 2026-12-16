"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, BadgePercent, Banknote, CheckCircle2, ChevronLeft, ChevronRight, FileText, Landmark, Ticket, X, type LucideIcon } from "lucide-react";
import { PAYMENT_METHODS, type FulfilmentStatus, type InvoiceStatus, type PaymentMethod } from "@/lib/types";
import { DAYS_CRITICAL_THRESHOLD, DAYS_WARNING_THRESHOLD } from "@/lib/money";
import { useCountUp } from "./useCountUp";

type SelectableMethod = (typeof PAYMENT_METHODS)[number];

const METHOD_ICON: Record<SelectableMethod, LucideIcon> = { CASH: Banknote, CHEQUE: FileText, NET_BANKING: Landmark, VOUCHER: Ticket, SCHEME: BadgePercent };
const METHOD_LABEL: Record<SelectableMethod, string> = { CASH: "Cash", CHEQUE: "Cheque", NET_BANKING: "Net Banking", VOUCHER: "Voucher", SCHEME: "Scheme" };

/** The CASH/CHEQUE/NET_BANKING/VOUCHER/SCHEME picker used everywhere a payment method is
 * recorded. UPI is deliberately never offered here — it only ever appears read-only on
 * historical payments. */
export function PaymentMethodPicker({
  value,
  onChange,
  size = "sm",
}: {
  value: PaymentMethod;
  onChange: (method: SelectableMethod) => void;
  /** "lg" for the big-tap agent/admin sale forms; "sm" for compact payment-collection forms. */
  size?: "sm" | "lg";
}) {
  return (
    // Laid out by the room the picker has, not the screen: three over two (both rows full) when
    // narrow, as in side panels and phones, and one row of five only when every label fits.
    <div className="@container">
      <div className="grid grid-cols-6 gap-2 @md:grid-cols-5">
        {PAYMENT_METHODS.map((m, i) => {
          const Icon = METHOD_ICON[m];
          return (
            <button
              key={m}
              type="button"
              onClick={() => onChange(m)}
              className={`btn min-w-0 flex-col !gap-1.5 whitespace-nowrap @md:col-span-1 ${i < 3 ? "col-span-2" : "col-span-3"} ${
                size === "lg" ? "h-16 text-sm" : "h-14 text-xs"
              } ${value === m ? "btn-primary" : "btn-secondary"}`}
            >
              <Icon className={`shrink-0 ${size === "lg" ? "h-5 w-5" : "h-4 w-4"}`} />
              {METHOD_LABEL[m]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Running-total trend line for a stat card: faint area, a line that draws in, and a pulsing end point. Needs at least two days of data. */
function Trend({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  if (max <= 0) return null;
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = 1 + (i / (values.length - 1)) * 62;
    const y = max === min ? 13 : 24 - ((v - min) / span) * 21;
    return [x, y] as const;
  });
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const [ex, ey] = pts[pts.length - 1];
  return (
    <svg className="stat-spark" viewBox="0 0 68 26" aria-hidden="true">
      <path className="ar" d={`${line} L63 24 L1 24 Z`} />
      <path className="ln" pathLength={1} d={line} />
      <circle className="ring" cx={ex} cy={ey} r={2.5} />
      <circle className="dot" cx={ex} cy={ey} r={2.5} />
    </svg>
  );
}

export function StatCard({
  label,
  value,
  icon: Icon,
  tone = "lime",
  trend,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  tone?: "lime" | "gold" | "rose" | "teal";
  /** Optional running totals, oldest first. Omit when there is no real series to show. */
  trend?: number[];
}) {
  const tones = {
    lime: "bg-success text-success-foreground",
    gold: "bg-warning text-warning-foreground",
    rose: "bg-danger text-danger-foreground",
    teal: "bg-info text-info-foreground",
  } as const;
  return (
    <div className="app-rise card stat-cell relative flex items-center gap-3 overflow-hidden p-4" data-tone={tone}>
      <div className={`rounded-lg p-1.5 ${tones[tone]}`}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="relative z-10 min-w-0">
        <p className="stat-label text-xs font-semibold text-muted-foreground">{label}</p>
        <p className="stat-value truncate text-lg font-bold tracking-[-.03em] tabular-nums">{useCountUp(value)}</p>
      </div>
      {trend && <Trend values={trend} />}
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  wide = false,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Use for content with a wide data grid (bulk-upload tables) instead of the usual form-width dialog. */
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  // Portalled to document.body: any ancestor with a CSS animation/transition ending on a
  // non-"none" transform (e.g. the .app-enter entrance animation's `both` fill-mode) becomes
  // a containing block for `position: fixed` descendants, which would otherwise pin this
  // dialog to that ancestor's box — invisible off-screen on any tab taller than the viewport.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-background/75 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`app-rise max-h-[90vh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card shadow-[var(--shadow-float)] sm:rounded-2xl ${wide ? "sm:max-w-4xl" : "sm:max-w-lg"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="text-base font-bold tracking-[-.02em]">{title}</h2>
          <button onClick={onClose} className="focus-ring rounded-lg p-1.5 text-muted-foreground hover:bg-secondary" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Alert({ kind, children }: { kind: "error" | "success" | "warning"; children: React.ReactNode }) {
  const styles = {
    error: "bg-danger/50 text-danger-foreground",
    success: "bg-success/50 text-success-foreground",
    warning: "bg-warning/50 text-warning-foreground",
  } as const;
  const Icon = kind === "success" ? CheckCircle2 : AlertTriangle;
  return (
    <div data-alert={kind} className={`flex items-start gap-2 rounded-xl px-3 py-2 text-sm font-medium ${styles[kind]}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function StatusBadge({ status }: { status: InvoiceStatus }) {
  const styles: Record<InvoiceStatus, string> = {
    PAID: "bg-success text-success-foreground",
    PARTIAL: "bg-warning text-warning-foreground",
    UNPAID: "bg-danger text-danger-foreground",
  };
  return <span className={`tag inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${styles[status]}`}>{status}</span>;
}

export function FulfilmentBadge({ status }: { status: FulfilmentStatus }) {
  const styles: Record<FulfilmentStatus, string> = {
    PENDING: "bg-info text-info-foreground",
    BILLED: "bg-warning text-warning-foreground",
    DISPATCHED: "bg-primary text-primary-foreground",
    CANCELLED: "bg-muted text-muted-foreground",
  };
  return <span className={`tag inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${styles[status]}`}>{status}</span>;
}

/**
 * "Days of credit" indicator for an outstanding balance's age — plain text under
 * DAYS_WARNING_THRESHOLD, amber past it, bold red past DAYS_CRITICAL_THRESHOLD
 * (lib/money.ts). Those two numbers are defaults, not a business rule; change them there.
 */
export function DaysOutstandingBadge({ days }: { days: number }) {
  const style =
    days > DAYS_CRITICAL_THRESHOLD
      ? "font-bold text-danger-foreground"
      : days > DAYS_WARNING_THRESHOLD
        ? "font-semibold text-warning-foreground"
        : "text-muted-foreground";
  return <span className={`tabular-nums ${style}`}>{days} day{days === 1 ? "" : "s"}</span>;
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-sm text-muted-foreground">{children}</div>;
}

/** The page size used by every paginated list in the dashboard. */
export const PAGE_SIZE = 20;

/**
 * Slices `items` into pages of `pageSize`. Clamps back down automatically when a filter
 * shrinks the list out from under the current page, so you're never stranded on an empty one.
 */
export function usePagination<T>(items: T[], pageSize = PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return items.slice(start, start + pageSize);
  }, [items, page, pageSize]);

  return { page, setPage, pageItems, totalPages, totalItems };
}

export function Pagination({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, totalItems);
  return (
    <div className="flex flex-col gap-2 border-t border-border px-4 py-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
      <span>
        Showing {start}–{end} of {totalItems}
      </span>
      <div className="flex items-center justify-end gap-1">
        <button
          type="button"
          className="btn btn-secondary px-2.5"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="px-2 tabular-nums">
          Page {page} of {totalPages}
        </span>
        <button
          type="button"
          className="btn btn-secondary px-2.5"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}

/** Placeholder rows in place of a spinner, so the data lands where the eye already is. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="w-full space-y-3 p-4">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="skel h-11" style={{ width: `${100 - (i % 3) * 9}%` }} />
      ))}
    </div>
  );
}
