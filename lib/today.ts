import type { OrderDTO, OutletLedger, ProductDTO } from "./types";
import { DAYS_CRITICAL_THRESHOLD, daysOutstanding, round2 } from "./money";

/** Stock that would last this many days or fewer is worth a warning. A default: change it here. */
export const LOW_COVER_DAYS = 5;
/** How far back selling speed is measured. */
const SPEED_DAYS = 14;
const DAY_MS = 86_400_000;

export interface RunningOut {
  productId: string;
  name: string;
  /** On the shelf less what pending orders will take. */
  free: number;
  perDay: number;
  daysLeft: number;
}

/**
 * Products that run out soon at the speed they have been selling. Stock comes off at billing, so
 * quantities on pending orders are taken off first. Products that have not sold lately are left out:
 * an item that is simply not stocked any more is not a warning.
 */
export function runningOut(products: ProductDTO[], orders: OrderDTO[], now = new Date()): RunningOut[] {
  const live = orders.filter((o) => o.fulfilmentStatus !== "CANCELLED");
  const since = now.getTime() - SPEED_DAYS * DAY_MS;
  // Only the latest finished orders are loaded; if they do not reach back far enough, measure over
  // the days they do cover instead of reading the gap as days without sales.
  const closed = orders.filter((o) => o.fulfilmentStatus === "DISPATCHED" || o.fulfilmentStatus === "CANCELLED").map((o) => Date.parse(o.createdAt));
  const from = Math.max(since, closed.length ? Math.min(...closed) : since);
  const days = Math.max(1, (now.getTime() - from) / DAY_MS);

  const sold = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const o of live) {
    for (const i of o.items) {
      if (Date.parse(o.createdAt) >= from) sold.set(i.productId, (sold.get(i.productId) ?? 0) + i.quantity);
      if (o.fulfilmentStatus === "PENDING") pending.set(i.productId, (pending.get(i.productId) ?? 0) + i.quantity);
    }
  }
  return products
    .flatMap((p) => {
      const perDay = (sold.get(p.id) ?? 0) / days;
      if (perDay <= 0 || typeof p.stockQty !== "number") return [];
      const free = Math.max(0, p.stockQty - (pending.get(p.id) ?? 0));
      return [{ productId: p.id, name: p.name, free, perDay: round2(perDay), daysLeft: Math.floor(free / perDay) }];
    })
    .filter((r) => r.daysLeft <= LOW_COVER_DAYS)
    .sort((a, b) => a.daysLeft - b.daysLeft || b.perDay - a.perDay);
}

/** How many orders are at a stage, and how long the oldest has waited, in days. */
export function waiting(orders: OrderDTO[], status: "PENDING" | "BILLED", now = new Date()): { count: number; oldestDays: number } {
  const list = orders.filter((o) => o.fulfilmentStatus === status);
  return { count: list.length, oldestDays: list.reduce((max, o) => Math.max(max, daysOutstanding(new Date(o.createdAt), now)), 0) };
}

/** Outlets whose oldest unpaid bill is past the critical age, and what they owe in all. */
export function overdue(ledgers: OutletLedger[]): { count: number; amount: number } {
  const late = ledgers.filter((l) => l.balance > 0 && (l.oldestInvoiceDays ?? 0) > DAYS_CRITICAL_THRESHOLD);
  return { count: late.length, amount: round2(late.reduce((s, l) => s + l.balance, 0)) };
}
