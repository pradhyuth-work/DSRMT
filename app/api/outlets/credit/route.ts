import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { creditNotesReady } from "@/lib/credit-ready";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { daysOutstanding, round2 } from "@/lib/money";
import { adjustmentRows } from "@/lib/ledger-rows";
import type { LedgerEntry, OutletCreditDTO } from "@/lib/types";

/**
 * Every outlet currently carrying an outstanding balance — available to admin and stock
 * (both can collect payments) and, view-only, agents (scoped to their own route), unlike
 * /api/reports which is admin-only because it also carries company-wide totals and staff
 * performance. Bounce charges and manual corrections are listed in `entries` and counted in
 * `balance`, the same as Outlet Ledgers, so field agents see the figure the admin sees. They
 * aren't tied to a bill, so a payment still settles only the open invoices.
 */
export async function GET(req: Request) {
  try {
    const user = await authorize(req, ["admin", "stock", "agent"]);

    const outlets = await prisma.outlet.findMany({
      where: {
        // Open bills, or a charge/correction that may leave money owing with every bill paid.
        OR: [
          { invoices: { some: { balanceDue: { gt: 0 }, fulfilmentStatus: { not: "CANCELLED" } } } },
          { balanceAdjustments: { some: {} } },
        ],
        route: user.role === "agent" ? { agentId: user.id } : undefined,
      },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        phone: true,
        route: { select: { name: true, agentId: true, agent: { select: { name: true } } } },
        invoices: {
          where: { fulfilmentStatus: { not: "CANCELLED" } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, invoiceNumber: true, totalAmount: true, balanceDue: true, createdAt: true, _count: { select: { items: true } } },
        },
        balanceAdjustments: { select: { delta: true, mode: true, reason: true, createdAt: true } },
        payments: {
          select: { id: true, amount: true, paymentMethod: true, chequeStatus: true, invoice: { select: { invoiceNumber: true } }, notes: true, createdAt: true },
        },
      },
    });

    const credits = (await creditNotesReady())
      ? await prisma.creditNote.findMany({ where: { outletId: { in: outlets.map((o) => o.id) } }, select: { outletId: true, number: true, noteDate: true, appliedAmount: true } })
      : [];

    const body: OutletCreditDTO[] = outlets.map((o) => {
      const openInvoices = o.invoices.filter((i) => i.balanceDue > 0);
      const rows: Omit<LedgerEntry, "runningBalance">[] = [
        ...o.invoices.map((inv) => ({
          date: inv.createdAt.toISOString(),
          type: "INVOICE" as const,
          reference: inv.invoiceNumber ?? "Unbilled",
          description: `Invoice (${inv._count.items} item${inv._count.items === 1 ? "" : "s"})`,
          debit: inv.totalAmount,
          credit: 0,
        })),
        ...o.payments.map((p) => ({
          date: p.createdAt.toISOString(),
          type: "PAYMENT" as const,
          reference: p.invoice?.invoiceNumber ?? "Unbilled",
          description: `${p.paymentMethod} payment${p.chequeStatus === "BOUNCED" ? " (bounced)" : ""}${p.notes ? ` — ${p.notes}` : ""}`,
          debit: 0,
          // A bounced cheque is on the ledger for the record only; its invoices are open again.
          credit: p.chequeStatus === "BOUNCED" ? 0 : p.amount,
        })),
      ];
      rows.push(...credits.filter((c) => c.outletId === o.id).map((c) => ({
        date: c.noteDate.toISOString(), type: "CREDIT_NOTE" as const, reference: c.number, description: "Credit note", debit: 0, credit: c.appliedAmount,
      })));
      rows.push(...adjustmentRows(o.balanceAdjustments));
      rows.sort((a, b) => a.date.localeCompare(b.date) || (a.type === "INVOICE" ? -1 : 1) - (b.type === "INVOICE" ? -1 : 1));
      let running = 0;
      const entries: LedgerEntry[] = rows.map((row) => {
        running = round2(running + row.debit - row.credit);
        return { ...row, runningBalance: running };
      });

      const adjustmentTotal = round2(o.balanceAdjustments.reduce((s, a) => s + a.delta, 0));

      return {
        outletId: o.id,
        outletName: o.name,
        phone: o.phone,
        routeName: o.route?.name ?? null,
        agentId: o.route?.agentId ?? null,
        agentName: o.route?.agent?.name ?? null,
        totalBilled: round2(o.invoices.reduce((s, i) => s + i.totalAmount, 0)),
        totalPaid: round2(o.payments.filter((p) => p.chequeStatus === "ACTIVE").reduce((s, p) => s + p.amount, 0)),
        balance: round2(openInvoices.reduce((s, i) => s + i.balanceDue, 0) + adjustmentTotal),
        adjustmentTotal,
        oldestInvoiceDays: openInvoices.length > 0 ? daysOutstanding(openInvoices[0].createdAt) : null,
        openInvoices: openInvoices.map((i) => ({
          id: i.id,
          invoiceNumber: i.invoiceNumber,
          balanceDue: i.balanceDue,
          totalAmount: i.totalAmount,
          createdAt: i.createdAt.toISOString(),
          daysOutstanding: daysOutstanding(i.createdAt),
        })),
        entries,
      };
    });

    const owing = body.filter((o) => o.openInvoices.length > 0 || o.balance > 0);

    // Stock incharge and field agents work this list to collect, so the longest-overdue
    // outlets come first. Admin keeps the alphabetical order.
    if (user.role !== "admin") {
      owing.sort((a, b) => (b.oldestInvoiceDays ?? -Infinity) - (a.oldestInvoiceDays ?? -Infinity));
    }

    return NextResponse.json(owing);
  } catch (err) {
    return errorResponse(err);
  }
}
