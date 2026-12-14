import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError, TRANSACTION_TIMEOUT_MS } from "@/lib/api";
import { round2, statusFromBalance } from "@/lib/money";
import { computeLine, type TaxMode } from "@/lib/gst";
import { lockInvoice } from "@/lib/orders";
import { creditNotesReady } from "@/lib/credit-ready";
import type { AuthUser, CreditNoteDTO, CreditNoteInput, CreditPreviewDTO, ReturnableDTO } from "@/lib/types";

export const CREDIT_PREFIX = "MTC";
/** The series was started outside the app, so the first note made here is MTC-3. */
export const CREDIT_FIRST = 3;

const NOT_READY = "Credit notes are not switched on yet: run supabase/migrations/0033_credit_notes.sql in the Supabase SQL editor.";
export async function requireCreditNotes(db?: Prisma.TransactionClient) {
  if (!(await creditNotesReady(db))) throw new HttpError(503, NOT_READY);
}

type Bill = Prisma.InvoiceGetPayload<{ include: { outlet: true; items: { include: { product: true } } } }>;

async function loadBill(db: Prisma.TransactionClient, invoiceId: string): Promise<Bill> {
  const inv = await db.invoice.findUnique({ where: { id: invoiceId }, include: { outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } } });
  if (!inv) throw new HttpError(404, "Bill not found");
  if (!inv.invoiceNumber || inv.billedOutside) throw new HttpError(409, "Only a bill made in the app can have a return");
  if (inv.fulfilmentStatus !== "BILLED" && inv.fulfilmentStatus !== "DISPATCHED") throw new HttpError(409, "Only a billed or dispatched invoice can have a return");
  return inv;
}

/** What has already been returned against each line of a bill. */
async function returnedSoFar(db: Prisma.TransactionClient, invoiceId: string) {
  const notes = await db.creditNote.findMany({ where: { invoiceId }, include: { items: true } });
  const byItem = new Map<string, { qty: number; amount: number; tax: number; taxable: number }>();
  for (const n of notes) {
    for (const it of n.items) {
      const x = byItem.get(it.invoiceItemId) ?? { qty: 0, amount: 0, tax: 0, taxable: 0 };
      x.qty += it.quantity; x.amount = round2(x.amount + it.subtotal); x.tax = round2(x.tax + it.taxAmt); x.taxable = round2(x.taxable + it.taxable);
      byItem.set(it.invoiceItemId, x);
    }
  }
  return { byItem, total: round2(notes.reduce((s, n) => s + n.totalAmount, 0)), numbers: notes.map((n) => n.number) };
}

/** The tax snapshot of a bill line, worked out now for an old line that has none. */
function lineSnapshot(inv: Bill, it: Bill["items"][number]) {
  const rate = it.gstRate ?? it.product.gstRate;
  if (it.taxable != null && it.taxAmt != null) return { rate, taxable: it.taxable, tax: it.taxAmt };
  const c = computeLine(inv.taxMode as TaxMode, it.unitPrice, it.quantity, rate, it.mrp ?? it.product.mrp);
  if (!c) throw new HttpError(409, `${it.product.name} has no MRP, so the GST on its return can't be worked out. Add the MRP under Products.`);
  return { rate, taxable: c.taxable, tax: c.tax };
}

/**
 * The credit lines and total for the quantities asked. Each line is that share of what was billed; returning
 * the last units takes exactly what is left, so several part returns add up to the bill to the paisa.
 */
async function work(db: Prisma.TransactionClient, inv: Bill, wanted: CreditNoteInput["items"]) {
  const done = await returnedSoFar(db, inv.id);
  const asked = new Map<string, number>();
  for (const w of wanted) asked.set(w.invoiceItemId, (asked.get(w.invoiceItemId) ?? 0) + w.quantity);
  const lines = [...asked].filter(([, q]) => q > 0).map(([invoiceItemId, quantity]) => {
    const it = inv.items.find((x) => x.id === invoiceItemId);
    if (!it) throw new HttpError(400, "That product is not on this bill");
    const prior = done.byItem.get(it.id) ?? { qty: 0, amount: 0, tax: 0, taxable: 0 };
    const left = it.quantity - prior.qty;
    if (quantity > left) throw new HttpError(400, `${it.product.name}: only ${left} left to return`);
    const s = lineSnapshot(inv, it);
    const last = quantity === left;
    const share = quantity / it.quantity;
    const subtotal = last ? round2(it.subtotal - prior.amount) : round2(it.subtotal * share);
    // An even number of paise, so CGST and SGST match (the portal insists).
    const taxAmt = last ? round2(s.tax - prior.tax) : round2(2 * round2((s.tax * share) / 2));
    const taxable = last ? round2(s.taxable - prior.taxable) : round2(s.taxable * share);
    return { invoiceItemId: it.id, productId: it.productId, name: it.product.name, quantity, unitPrice: it.unitPrice, subtotal, mrp: it.mrp ?? it.product.mrp, hsnCode: it.hsnCode ?? it.product.hsnCode, gstRate: s.rate, taxable, taxAmt };
  });
  if (lines.length === 0) throw new HttpError(400, "Enter a quantity to return");
  const exact = round2(lines.reduce((s, l) => s + l.subtotal, 0));
  const everything = inv.items.every((it) => (done.byItem.get(it.id)?.qty ?? 0) + (asked.get(it.id) ?? 0) >= it.quantity);
  // Rupees, like the bill; never more than what is left of the bill.
  const remaining = round2(inv.totalAmount - done.total);
  const total = everything ? remaining : Math.min(Math.round(exact), remaining);
  const tax = round2(lines.reduce((s, l) => s + l.taxAmt, 0));
  return { lines, total, tax, taxable: round2(exact - tax), roundOff: round2(total - exact) };
}

/** Where the credit goes: this bill first, then the outlet's oldest unpaid bills; the rest stays as outlet credit. */
async function allocate(db: Prisma.TransactionClient, inv: Bill, total: number) {
  const others = await db.invoice.findMany({
    where: { outletId: inv.outletId, id: { not: inv.id }, balanceDue: { gt: 0 }, fulfilmentStatus: { not: "CANCELLED" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  let left = total;
  const parts: { id: string; number: string | null; applied: number; balanceDue: number; paidAmount: number }[] = [];
  for (const b of [inv, ...others]) {
    const applied = round2(Math.min(left, Math.max(0, b.balanceDue)));
    if (applied <= 0) continue;
    parts.push({ id: b.id, number: b.invoiceNumber, applied, balanceDue: round2(b.balanceDue - applied), paidAmount: b.paidAmount });
    left = round2(left - applied);
  }
  return { parts, creditBalance: left };
}

async function nextSeq(db: Prisma.TransactionClient) {
  const top = await db.creditNote.aggregate({ _max: { seq: true } });
  return Math.max(CREDIT_FIRST, (top._max.seq ?? 0) + 1);
}

/** The bill's lines with what can still be returned on each. */
export async function returnable(invoiceId: string): Promise<ReturnableDTO> {
  await requireCreditNotes();
  const inv = await loadBill(prisma, invoiceId);
  const done = await returnedSoFar(prisma, inv.id);
  return {
    invoiceId: inv.id, invoiceNumber: inv.invoiceNumber!, outletName: inv.outlet.name, totalAmount: inv.totalAmount, balanceDue: inv.balanceDue,
    existing: done.numbers,
    items: inv.items.map((it) => ({ invoiceItemId: it.id, name: it.product.name, quantity: it.quantity, returned: done.byItem.get(it.id)?.qty ?? 0, unitPrice: it.unitPrice, gstRate: it.gstRate ?? it.product.gstRate })),
  };
}

/** What a return would do, without saving anything. */
export async function previewCreditNote(input: CreditNoteInput): Promise<CreditPreviewDTO> {
  await requireCreditNotes();
  const inv = await loadBill(prisma, input.invoiceId);
  const w = await work(prisma, inv, input.items);
  const a = await allocate(prisma, inv, w.total);
  const own = a.parts.find((p) => p.id === inv.id);
  return {
    number: `${CREDIT_PREFIX}-${await nextSeq(prisma)}`, total: w.total, taxable: w.taxable, tax: w.tax, roundOff: w.roundOff,
    balanceBefore: inv.balanceDue, balanceAfter: own ? own.balanceDue : inv.balanceDue,
    others: a.parts.filter((p) => p.id !== inv.id).map((p) => ({ invoiceNumber: p.number ?? "Unbilled order", applied: p.applied })),
    creditBalance: a.creditBalance,
  };
}

export async function createCreditNote(input: CreditNoteInput, user: AuthUser): Promise<CreditNoteDTO> {
  const id = await prisma.$transaction(async (tx) => {
    await requireCreditNotes(tx);
    // One credit note at a time: numbering, quantities left and balances all depend on it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('credit_series'))`;
    await lockInvoice(tx, input.invoiceId);
    const inv = await loadBill(tx, input.invoiceId);
    // Same lock as balance corrections and cheque bounces.
    await tx.$queryRaw`SELECT "id" FROM "Outlet" WHERE "id" = ${inv.outletId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "outletId" = ${inv.outletId} AND "fulfilmentStatus" <> 'CANCELLED' FOR UPDATE`;
    const w = await work(tx, inv, input.items);
    if (w.total <= 0) throw new HttpError(400, "Nothing left to credit on this bill");
    const a = await allocate(tx, inv, w.total);
    const seq = await nextSeq(tx);
    const number = `${CREDIT_PREFIX}-${seq}`;

    // Read before the bills are changed, so the correction entry records the balance it started from.
    let oldBalance = 0;
    if (a.creditBalance > 0) {
      const [bills, fixes] = await Promise.all([
        tx.invoice.aggregate({ where: { outletId: inv.outletId, fulfilmentStatus: { not: "CANCELLED" } }, _sum: { balanceDue: true } }),
        tx.balanceAdjustment.aggregate({ where: { outletId: inv.outletId }, _sum: { delta: true } }),
      ]);
      const applied = round2(w.total - a.creditBalance);
      oldBalance = round2((bills._sum.balanceDue ?? 0) + (fixes._sum.delta ?? 0) - applied);
    }

    for (const p of a.parts) {
      await tx.invoice.update({ where: { id: p.id }, data: { balanceDue: p.balanceDue, status: statusFromBalance(p.balanceDue, p.paidAmount) } });
    }
    if (a.creditBalance > 0) {
      await tx.balanceAdjustment.create({
        data: { outletId: inv.outletId, oldBalance, newBalance: round2(oldBalance - a.creditBalance), delta: -a.creditBalance, mode: "adjust", reason: `Unused credit from ${number}`, createdById: user.id },
      });
    }

    const note = await tx.creditNote.create({
      data: {
        number, seq, invoiceId: inv.id, outletId: inv.outletId, reason: input.reason, restocked: input.restock,
        totalAmount: w.total, appliedAmount: round2(w.total - a.creditBalance), creditBalance: a.creditBalance,
        placeOfSupply: inv.placeOfSupply, buyerGstin: (inv.outlet.gstNumber ?? "").trim().toUpperCase() || null,
        createdById: user.id, createdByName: user.name,
        items: { create: w.lines.map(({ name: _name, ...line }) => line) },
      },
    });

    if (input.restock) {
      for (const l of w.lines) {
        await tx.product.update({ where: { id: l.productId }, data: { stockQty: { increment: l.quantity } } });
        await tx.stockMovement.create({ data: { productId: l.productId, change: l.quantity, type: "ADJUST", reason: `Sales return ${number} (${inv.invoiceNumber})`, invoiceId: inv.id, staffId: user.id } });
      }
    }
    return note.id;
  }, { timeout: TRANSACTION_TIMEOUT_MS });
  return (await listCreditNotes(id))[0];
}

export async function listCreditNotes(id?: string): Promise<CreditNoteDTO[]> {
  await requireCreditNotes();
  const rows = await prisma.creditNote.findMany({
    where: id ? { id } : undefined,
    orderBy: { seq: "desc" },
    take: 500,
    include: { invoice: { select: { invoiceNumber: true } }, outlet: { select: { name: true } }, items: { include: { product: { select: { name: true } } } } },
  });
  return rows.map((n) => ({
    id: n.id, number: n.number, noteDate: n.noteDate.toISOString(), invoiceId: n.invoiceId, invoiceNumber: n.invoice.invoiceNumber ?? "",
    outletName: n.outlet.name, gstin: n.buyerGstin, reason: n.reason, restocked: n.restocked, totalAmount: n.totalAmount, creditBalance: n.creditBalance,
    summary: n.items.map((i) => `${i.quantity} × ${i.product.name}`).join(", "),
    irnStatus: n.irnStatus, irn: n.irn, irnError: n.irnError, irnTest: n.irnTest,
  }));
}

/** Refuses to cancel or reverse a bill that has a credit note against it. */
export async function assertNoCreditNotes(db: Prisma.TransactionClient, invoiceId: string) {
  if (!(await creditNotesReady(db))) return;
  const n = await db.creditNote.findFirst({ where: { invoiceId }, select: { number: true } });
  if (n) throw new HttpError(409, `Credit note ${n.number} is made against this bill, so it can't be cancelled or corrected`);
}

