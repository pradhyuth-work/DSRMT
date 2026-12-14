import { prisma } from "./prisma";
import { creditNotesReady } from "./credit-ready";
import { DAYS_CRITICAL_THRESHOLD, daysOutstanding, round2 } from "./money";
import type {
  LedgerEntry,
  OutletLedger,
  OutletSalesRow,
  ProductSalesRow,
  ReportsResponse,
  SalesReportResponse,
  SkuMatrixResponse,
  StaffPerformance,
} from "./types";

// Cancelled orders never have payments (cancelling is refused once money is collected),
// so excluding them from billing keeps every total consistent.
const notCancelled = { fulfilmentStatus: { not: "CANCELLED" } } as const;

export interface ReportsRange {
  from?: Date;
  to?: Date;
}

/**
 * Dashboard totals (except the month* figures) and outlet ledgers are all-time. Only staffPerformance is
 * date-filtered (by `range`, when given): sales figures by the order's date, collection
 * figures by the payment's date — that's the accrual-vs-cash distinction the two numbers
 * actually represent, so a payment collected today against an old order still counts today.
 */
/** Start of the current calendar month in India time (UTC+05:30), as a UTC instant, plus its label. */
function currentMonthIst(now = new Date()) {
  const IST_MS = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now.getTime() + IST_MS);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_MS);
  const label = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(now);
  return { start, label };
}

/** Running total per day from `start` (an IST month start) through `now`; one value per day, last = month-to-date total. */
function dailyRunningTotals(start: Date, rows: Array<{ at: Date; amount: number }>, now = new Date()): number[] {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const days = Math.max(1, Math.floor((now.getTime() - start.getTime()) / DAY_MS) + 1);
  const perDay = new Array<number>(days).fill(0);
  for (const r of rows) {
    const i = Math.floor((r.at.getTime() - start.getTime()) / DAY_MS);
    if (i >= 0 && i < days) perDay[i] += r.amount;
  }
  let running = 0;
  return perDay.map((v) => round2((running += v)));
}

export async function buildReports(range: ReportsRange = {}): Promise<ReportsResponse> {
  const month = currentMonthIst();
  const dateFilter = range.from || range.to ? { gte: range.from, lte: range.to } : undefined;

  const [invoiceTotals, paymentTotals, monthInvoices, monthPayments, stockTotals, outlets, staff, staffInvoices, staffPayments] =
    await Promise.all([
      prisma.invoice.aggregate({ where: notCancelled, _sum: { totalAmount: true, balanceDue: true }, _count: true }),
      prisma.paymentCollection.aggregate({ where: { chequeStatus: "ACTIVE" }, _sum: { amount: true } }),
      prisma.invoice.aggregate({ where: { ...notCancelled, createdAt: { gte: month.start } }, _sum: { totalAmount: true } }),
      prisma.paymentCollection.aggregate({ where: { chequeStatus: "ACTIVE", createdAt: { gte: month.start } }, _sum: { amount: true } }),
      prisma.product.findMany({ select: { stockQty: true, unitPrice: true } }),
      prisma.outlet.findMany({
        orderBy: { name: "asc" },
        include: {
          route: { select: { name: true, agentId: true, agent: { select: { name: true } } } },
          invoices: {
            where: notCancelled,
            select: { id: true, invoiceNumber: true, totalAmount: true, balanceDue: true, createdAt: true, _count: { select: { items: true } } },
          },
          payments: {
            select: {
              id: true,
              amount: true,
              paymentMethod: true,
              chequeStatus: true,
              invoiceId: true,
              invoice: { select: { invoiceNumber: true } },
              notes: true,
              createdAt: true,
            },
          },
          balanceAdjustments: {
            orderBy: { createdAt: "asc" },
            select: { id: true, delta: true, mode: true, reason: true, createdAt: true },
          },
        },
      }),
      prisma.staff.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, phone: true } }),
      prisma.invoice.groupBy({
        by: ["staffId"],
        where: { ...notCancelled, createdAt: dateFilter },
        _count: { _all: true },
        _sum: { totalAmount: true, balanceDue: true },
      }),
      prisma.paymentCollection.groupBy({
        by: ["staffId", "paymentMethod"],
        // A bounced cheque is not money collected.
        where: { createdAt: dateFilter, chequeStatus: "ACTIVE" },
        _sum: { amount: true },
      }),
    ]);

  const credits = (await creditNotesReady())
    ? await prisma.creditNote.findMany({ select: { outletId: true, number: true, noteDate: true, totalAmount: true, appliedAmount: true, invoice: { select: { invoiceNumber: true } } } })
    : [];
  const creditsByOutlet = new Map<string, typeof credits>();
  for (const c of credits) creditsByOutlet.set(c.outletId, [...(creditsByOutlet.get(c.outletId) ?? []), c]);

  const now = new Date();
  const [monthInvoiceRows, monthPaymentRows] = await Promise.all([
    prisma.invoice.findMany({ where: { ...notCancelled, createdAt: { gte: month.start } }, select: { createdAt: true, totalAmount: true } }),
    prisma.paymentCollection.findMany({ where: { chequeStatus: "ACTIVE", createdAt: { gte: month.start } }, select: { createdAt: true, amount: true } }),
  ]);
  const trends = {
    billed: dailyRunningTotals(month.start, monthInvoiceRows.map((r) => ({ at: r.createdAt, amount: r.totalAmount })), now),
    collected: dailyRunningTotals(month.start, monthPaymentRows.map((r) => ({ at: r.createdAt, amount: r.amount })), now),
  };
  const outletLedgers: OutletLedger[] = outlets.map((outlet) => {
    const rows: Omit<LedgerEntry, "runningBalance">[] = [
      ...outlet.invoices.map((inv) => ({
        date: inv.createdAt.toISOString(),
        type: "INVOICE" as const,
        reference: inv.invoiceNumber ?? "Unbilled",
        description: `Invoice (${inv._count.items} item${inv._count.items === 1 ? "" : "s"})`,
        debit: inv.totalAmount,
        credit: 0,
      })),
      ...outlet.payments.map((p) => ({
        date: p.createdAt.toISOString(),
        type: "PAYMENT" as const,
        reference: p.invoice?.invoiceNumber ?? "Unbilled",
        // A bounced cheque stays on the ledger for the record but is worth nothing: the
        // invoices it settled are open again, so it must not be credited a second time.
        description: `${p.paymentMethod} payment${p.chequeStatus === "BOUNCED" ? " (bounced)" : ""}${p.notes ? ` — ${p.notes}` : ""}`,
        debit: 0,
        credit: p.chequeStatus === "BOUNCED" ? 0 : p.amount,
      })),
      // Only the part taken off bills: any unused part is its own correction entry below.
      ...(creditsByOutlet.get(outlet.id) ?? []).map((c) => ({
        date: c.noteDate.toISOString(),
        type: "CREDIT_NOTE" as const,
        reference: c.number,
        description: `Credit note against ${c.invoice.invoiceNumber ?? "bill"}${c.appliedAmount < c.totalAmount ? ` (total ${c.totalAmount})` : ""}`,
        debit: 0,
        credit: c.appliedAmount,
      })),
      // A positive delta means the balance went up (a debit — they owe more); a negative
      // delta means it went down (a credit). Folding corrections in here, rather than only
      // tracking them in BalanceAdjustment, is what keeps the running balance below always
      // equal to sum(open invoices) + sum(corrections) — see the model's doc comment.
      ...outlet.balanceAdjustments.map((a) => ({
        date: a.createdAt.toISOString(),
        type: "ADJUSTMENT" as const,
        reference: "Correction",
        description: `Balance ${a.mode === "set" ? "set" : "adjusted"} — ${a.reason}`,
        debit: a.delta > 0 ? a.delta : 0,
        credit: a.delta < 0 ? -a.delta : 0,
      })),
    ];
    // Chronological; on identical timestamps invoices come before the payments/adjustments that follow them.
    rows.sort((a, b) => a.date.localeCompare(b.date) || (a.type === "INVOICE" ? -1 : 1) - (b.type === "INVOICE" ? -1 : 1));

    let running = 0;
    const entries: LedgerEntry[] = rows.map((row) => {
      running = round2(running + row.debit - row.credit);
      return { ...row, runningBalance: running };
    });

    const totalBilled = round2(outlet.invoices.reduce((s, i) => s + i.totalAmount, 0));
    const totalPaid = round2(outlet.payments.filter((p) => p.chequeStatus === "ACTIVE").reduce((s, p) => s + p.amount, 0));
    const adjustmentSum = round2(outlet.balanceAdjustments.reduce((s, a) => s + a.delta, 0));
    const openInvoices = outlet.invoices
      .filter((i) => i.balanceDue > 0)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    return {
      outletId: outlet.id,
      outletName: outlet.name,
      phone: outlet.phone,
      routeId: outlet.routeId,
      routeName: outlet.route?.name ?? null,
      agentId: outlet.route?.agentId ?? null,
      agentName: outlet.route?.agent?.name ?? null,
      hidden: outlet.hidden,
      totalBilled,
      totalPaid,
      balance: round2(outlet.invoices.reduce((s, i) => s + i.balanceDue, 0) + adjustmentSum),
      oldestInvoiceDays: openInvoices.length > 0 ? daysOutstanding(openInvoices[0].createdAt, now) : null,
      openInvoices: openInvoices.map((i) => ({
        id: i.id,
        invoiceNumber: i.invoiceNumber,
        balanceDue: i.balanceDue,
        createdAt: i.createdAt.toISOString(),
        daysOutstanding: daysOutstanding(i.createdAt, now),
      })),
      entries,
    };
  });

  const outletsOver30Days = outletLedgers.filter((l) => l.balance > 0 && (l.oldestInvoiceDays ?? 0) > DAYS_CRITICAL_THRESHOLD).length;

  // dashboard.totalOutstanding intentionally stays invoice-only (unlike each outlet's own
  // `balance` above, which folds in manual corrections) — it's "money genuinely owed
  // against real invoices system-wide", a different figure from any one outlet's corrected
  // ledger total, and nobody asked for the headline number to move because of a correction.

  const staffPerformance: StaffPerformance[] = staff.map((member) => {
    const inv = staffInvoices.find((g) => g.staffId === member.id);
    // UPI is excluded from the "new payment" flow but a historical row can still carry it —
    // fold it into totalCollected without giving it its own column.
    const sumFor = (method: "CASH" | "CHEQUE" | "NET_BANKING" | "VOUCHER" | "SCHEME" | "UPI") =>
      staffPayments.find((g) => g.staffId === member.id && g.paymentMethod === method)?._sum.amount ?? 0;
    const cashCollected = round2(sumFor("CASH"));
    const chequeCollected = round2(sumFor("CHEQUE"));
    const netBankingCollected = round2(sumFor("NET_BANKING"));
    const voucherCollected = round2(sumFor("VOUCHER"));
    const schemeCollected = round2(sumFor("SCHEME"));
    const legacyUpiCollected = round2(sumFor("UPI"));
    return {
      staffId: member.id,
      staffName: member.name,
      phone: member.phone,
      totalOrders: inv?._count._all ?? 0,
      totalSales: round2(inv?._sum.totalAmount ?? 0),
      totalCollected: round2(cashCollected + chequeCollected + netBankingCollected + voucherCollected + schemeCollected + legacyUpiCollected),
      cashCollected,
      chequeCollected,
      netBankingCollected,
      voucherCollected,
      schemeCollected,
      uncollectedBalance: round2(inv?._sum.balanceDue ?? 0),
    };
  });

  return {
    dashboard: {
      totalBilled: round2(invoiceTotals._sum.totalAmount ?? 0),
      totalCollected: round2(paymentTotals._sum.amount ?? 0),
      totalOutstanding: round2(invoiceTotals._sum.balanceDue ?? 0),
      // The headline cards show the current calendar month (India time) for billed and collected.
      monthLabel: month.label,
      monthBilled: round2(monthInvoices._sum.totalAmount ?? 0),
      monthCollected: round2(monthPayments._sum.amount ?? 0),
      // Stock value in hand = on-hand quantity × standard unit price, summed over all products.
      totalStockValue: round2(stockTotals.reduce((s, p) => s + p.stockQty * p.unitPrice, 0)),
      invoiceCount: invoiceTotals._count,
      outletsOver30Days,
      trends,
    },
    outletLedgers,
    staffPerformance,
  };
}

export interface SalesReportFilters {
  from?: Date;
  to?: Date;
  outletId?: string;
}

/**
 * The admin "Sales reports" view: orders and payments dated within `filters.from`/`to`
 * (same accrual-vs-cash split as staffPerformance), optionally narrowed to one outlet.
 * By-product and SKU-matrix quantities come from invoice line items, not payments.
 */
export async function buildSalesReport(filters: SalesReportFilters = {}): Promise<SalesReportResponse> {
  const dateFilter = filters.from || filters.to ? { gte: filters.from, lte: filters.to } : undefined;
  const invoiceWhere = { ...notCancelled, createdAt: dateFilter, outletId: filters.outletId };
  const paymentWhere = { createdAt: dateFilter, outletId: filters.outletId, chequeStatus: "ACTIVE" as const };

  const returns = (await creditNotesReady())
    ? await prisma.creditNote.groupBy({ by: ["outletId"], where: { noteDate: dateFilter, outletId: filters.outletId }, _sum: { totalAmount: true } })
    : [];
  const returnsByOutlet = new Map(returns.map((r) => [r.outletId, round2(r._sum.totalAmount ?? 0)]));

  const [invoices, payments] = await Promise.all([
    prisma.invoice.findMany({
      where: invoiceWhere,
      select: {
        id: true,
        totalAmount: true,
        balanceDue: true,
        createdAt: true,
        outletId: true,
        outlet: { select: { name: true } },
        items: {
          select: {
            productId: true,
            quantity: true,
            subtotal: true,
            product: { select: { name: true, unitPrice: true } },
          },
        },
      },
    }),
    prisma.paymentCollection.groupBy({ by: ["outletId"], where: paymentWhere, _sum: { amount: true } }),
  ]);

  const totalSales = round2(invoices.reduce((s, inv) => s + inv.totalAmount, 0));
  const totalPayments = round2(payments.reduce((s, p) => s + (p._sum.amount ?? 0), 0));
  const paymentsByOutlet = new Map(payments.map((p) => [p.outletId, round2(p._sum.amount ?? 0)]));

  const productAgg = new Map<string, { productName: string; unitPrice: number; orders: Set<string>; qtySold: number; revenue: number }>();
  const outletAgg = new Map<string, { outletName: string; orders: number; grossSales: number; oldestUnpaid: Date | null }>();

  for (const inv of invoices) {
    const outlet = outletAgg.get(inv.outletId) ?? { outletName: inv.outlet.name, orders: 0, grossSales: 0, oldestUnpaid: null };
    outlet.orders += 1;
    outlet.grossSales = round2(outlet.grossSales + inv.totalAmount);
    if (inv.balanceDue > 0 && (outlet.oldestUnpaid === null || inv.createdAt < outlet.oldestUnpaid)) {
      outlet.oldestUnpaid = inv.createdAt;
    }
    outletAgg.set(inv.outletId, outlet);

    for (const item of inv.items) {
      const p = productAgg.get(item.productId) ?? {
        productName: item.product.name,
        unitPrice: item.product.unitPrice,
        orders: new Set<string>(),
        qtySold: 0,
        revenue: 0,
      };
      p.orders.add(inv.id);
      p.qtySold += item.quantity;
      p.revenue = round2(p.revenue + item.subtotal);
      productAgg.set(item.productId, p);
    }
  }

  const byProduct: ProductSalesRow[] = [...productAgg.entries()]
    .map(([productId, p]) => ({
      productId,
      productName: p.productName,
      unitPrice: p.unitPrice,
      orders: p.orders.size,
      qtySold: p.qtySold,
      revenue: p.revenue,
      pctOfTotal: totalSales > 0 ? round2((p.revenue / totalSales) * 100) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const byOutlet: OutletSalesRow[] = [...outletAgg.entries()]
    .map(([outletId, o]) => {
      const paymentsReceived = paymentsByOutlet.get(outletId) ?? 0;
      return {
        outletId,
        outletName: o.outletName,
        orders: o.orders,
        grossSales: o.grossSales,
        paymentsReceived,
        balance: round2(o.grossSales - paymentsReceived - (returnsByOutlet.get(outletId) ?? 0)),
        oldestInvoiceDays: o.oldestUnpaid ? daysOutstanding(o.oldestUnpaid) : null,
      };
    })
    .sort((a, b) => b.grossSales - a.grossSales);

  const skuOutlets = [...outletAgg.entries()]
    .map(([id, o]) => ({ id, name: o.outletName, total: 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const skuProducts = byProduct
    .map((p) => ({ id: p.productId, name: p.productName, total: 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const outletIndex = new Map(skuOutlets.map((o, i) => [o.id, i]));
  const productIndex = new Map(skuProducts.map((p, i) => [p.id, i]));
  const cells: number[][] = skuOutlets.map(() => skuProducts.map(() => 0));

  for (const inv of invoices) {
    const oi = outletIndex.get(inv.outletId);
    if (oi === undefined) continue;
    for (const item of inv.items) {
      const pi = productIndex.get(item.productId);
      if (pi === undefined) continue;
      cells[oi][pi] += item.quantity;
      skuOutlets[oi].total += item.quantity;
      skuProducts[pi].total += item.quantity;
    }
  }

  const skuMatrix: SkuMatrixResponse = { outlets: skuOutlets, products: skuProducts, cells };

  return { ordersCount: invoices.length, totalSales, totalPayments, byProduct, byOutlet, skuMatrix };
}
