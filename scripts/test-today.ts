import assert from "node:assert/strict";
import type { OrderDTO, OutletLedger, ProductDTO } from "../lib/types";
import { daysOutstanding } from "../lib/money";
import { coverText, overdue, runningOut, waiting } from "../lib/today";

const now = new Date("2026-12-23T12:00:00+05:30");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const product = (id: string, stockQty?: number) => ({ id, name: id, stockQty }) as ProductDTO;
const order = (days: number, fulfilmentStatus: OrderDTO["fulfilmentStatus"], items: [string, number][]) =>
  ({ createdAt: ago(days), fulfilmentStatus, items: items.map(([productId, quantity]) => ({ productId, quantity })) }) as OrderDTO;

// 140 sold over 14 days = 10 a day; 45 on the shelf less 15 pending = 30 = 3 days (pending counts as demand too: 155/14 a day).
const orders = [order(20, "DISPATCHED", [["a", 999]]), order(10, "DISPATCHED", [["a", 70], ["b", 70]]), order(3, "DISPATCHED", [["a", 70]]), order(0, "PENDING", [["a", 15]])];
const low = runningOut([product("a", 45), product("b", 500), product("never-sold", 0), product("agent-view")], orders, now);
assert.deepEqual(low.map((r) => [r.productId, r.free, r.daysLeft]), [["a", 30, 2]], "only the fast seller is flagged, and a product that never sold is not");

// Cancelled orders are neither sales nor claims on stock.
assert.equal(runningOut([product("a", 10)], [order(20, "DISPATCHED", []), order(1, "CANCELLED", [["a", 500]])], now).length, 0);

// When loaded history is short, speed is measured over the days it covers.
assert.equal(runningOut([product("a", 100)], [order(2, "DISPATCHED", [["a", 100]])], now)[0].daysLeft, 2);

assert.deepEqual(waiting([order(41, "PENDING", []), order(1, "PENDING", []), order(9, "BILLED", [])], "PENDING", now), { count: 2, oldestDays: 41 });
assert.deepEqual(waiting([], "BILLED", now), { count: 0, oldestDays: 0 });

// A billed order waits from the day it was billed, not the day it was taken.
assert.equal(waiting([{ ...order(37, "BILLED", []), billedAt: ago(0) }], "BILLED", now).oldestDays, 0);

const cover = (stock: number, free: number, daysLeft: number) => coverText({ productId: "a", name: "a", perDay: 1, stock, free, daysLeft });
assert.equal(cover(0, 0, 0), "none left");
assert.equal(cover(60, 0, 0), "all promised to orders");
assert.equal(cover(5, 5, 0), "under a day left");
assert.equal(cover(10, 10, 1), "1 day left");

const ledger = (balance: number, bills: [number, number][]) =>
  ({ balance, openInvoices: bills.map(([balanceDue, daysOutstanding]) => ({ balanceDue, daysOutstanding })) }) as OutletLedger;
assert.deepEqual(
  overdue([
    ledger(127630, [[4240, 34], [123390, 2]]), // one late bill does not make the rest late
    ledger(50, [[50, 30]]), // exactly 30 days is not over 30
    ledger(-20, [[80, 90]]), // in credit overall: nothing to chase
    ledger(300, [[500, 45]]), // a manual credit took 200 off
    ledger(10, []),
  ]),
  { count: 2, amount: 4540 },
);
// Days go by the Indian calendar date, not blocks of 24 hours, whatever clock the server runs on.
const at = new Date("2026-12-24T12:55:00+05:30");
const days = (iso: string) => daysOutstanding(new Date(iso), at);
assert.equal(days("2026-11-06T13:41:00+05:30"), 48);
assert.equal(days("2026-12-16T12:42:00+05:30"), 8);
assert.equal(days("2026-12-16T14:28:00+05:30"), 8, "same date, same age");
assert.equal(days("2026-12-23T23:59:00+05:30"), 1);
assert.equal(days("2026-12-24T00:01:00+05:30"), 0);
assert.equal(days("2026-12-25T10:00:00+05:30"), 0);
console.log("today: all checks passed");
