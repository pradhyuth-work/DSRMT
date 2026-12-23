import assert from "node:assert/strict";
import type { OrderDTO, OutletLedger, ProductDTO } from "../lib/types";
import { overdue, runningOut, waiting } from "../lib/today";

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

const ledger = (balance: number, oldestInvoiceDays: number | null) => ({ balance, oldestInvoiceDays }) as OutletLedger;
assert.deepEqual(overdue([ledger(100.5, 31), ledger(50, 30), ledger(-20, 90), ledger(200, 45), ledger(10, null)]), { count: 2, amount: 300.5 });
console.log("today: all checks passed");
