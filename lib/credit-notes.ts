import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError, TRANSACTION_TIMEOUT_MS } from "@/lib/api";
import { round2, statusFromBalance } from "@/lib/money";
import { computeLine, supplyState, type TaxMode } from "@/lib/gst";
import { lockInvoice } from "@/lib/orders";
import { billsByItem, billsOf, creditNotesReady } from "@/lib/credit-ready";
import type { AuthUser, BillCreditInput, CreditNoteDTO, CreditNoteInput, CreditPreviewDTO, OutletCreditInput, OutletReturnableDTO, ReturnableDTO } from "@/lib/types";

export const CREDIT_PREFIX = "MTC";
/** The series was started outside the app, so the first note made here is MTC-3. */
export const CREDIT_FIRST = 3;

const NOT_READY = "Credit notes are not switched on yet: run supabase/migrations/0033_credit_notes.sql in the Supabase SQL editor.";
export async function requireCreditNotes(db?: Prisma.TransactionClient) {
  if (!(await creditNotesReady(db))) throw new HttpError(503, NOT_READY);
}

type Bill = Prisma.InvoiceGetPayload<{ include: { outlet: true; items: { include: { product: true } } } }>;

/** The oldest orders were given their own id as a bill number; a credit note can't quote that. */
const hasNumber = (inv: Bill) => !!inv.invoiceNumber && inv.invoiceNumber !== inv.id;
const billDate = (inv: Bill) => inv.billedAt ?? inv.createdAt;
/** Bills made outside the app don't reliably carry a place of supply, so theirs is worked out from the outlet. */
const placeOf = (inv: Bill) => (inv.billedOutside ? supplyState(inv.outlet.gstNumber, inv.outlet.pincode) : inv.placeOfSupply);

async function loadBill(db: Prisma.TransactionClient, invoiceId: string): Promise<Bill> {
  const inv = await db.invoice.findUnique({ where: { id: invoiceId }, include: { outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } } });
  if (!inv) throw new HttpError(404, "Bill not found");
  if (!hasNumber(inv)) throw new HttpError(409, "This order has no bill number, so a credit note can't be made against it");
  if (inv.fulfilmentStatus !== "BILLED" && inv.fulfilmentStatus !== "DISPATCHED") throw new HttpError(409, "Only a billed or dispatched invoice can have a return");
  return inv;
}

/**
 * The outlet's bills that goods can be returned against, newest first, made in the app or outside it. One credit note has one place of
 * supply, so bills for another state than the latest one are left out (each can still be returned by itself).
 */
async function outletBills(db: Prisma.TransactionClient, outletId: string): Promise<{ bills: Bill[]; skipped: number }> {
  const all = await db.invoice.findMany({
    where: { outletId, fulfilmentStatus: { in: ["BILLED", "DISPATCHED"] } },
    include: { outlet: true, items: { include: { product: true }, orderBy: { id: "asc" } } },
  });
  const numbered = all.filter(hasNumber).sort((a, b) => billDate(b).getTime() - billDate(a).getTime() || b.id.localeCompare(a.id));
  const bills = numbered.filter((i) => placeOf(i) === placeOf(numbered[0]));
  return { bills, skipped: all.length - bills.length };
}

type Done = { qty: number; amount: number; tax: number; taxable: number };
const NONE: Done = { qty: 0, amount: 0, tax: 0, taxable: 0 };

/** What has already been returned against each line, and credited against each bill, by any credit note. */
async function returnedSoFar(db: Prisma.TransactionClient, bills: Bill[]) {
  const billOf = new Map(bills.flatMap((b) => b.items.map((it) => [it.id, b.id] as const)));
  const notes = await db.creditNote.findMany({ where: { items: { some: { invoiceItemId: { in: [...billOf.keys()] } } } }, include: { items: true }, orderBy: { seq: "asc" } });
  const byItem = new Map<string, Done>();
  const byBill = new Map<string, number>();
  for (const n of notes) {
    const share = new Map<string, number>();
    for (const it of n.items) {
      const bill = billOf.get(it.invoiceItemId);
      if (!bill) continue;
      const x = byItem.get(it.invoiceItemId) ?? NONE;
      byItem.set(it.invoiceItemId, { qty: x.qty + it.quantity, amount: round2(x.amount + it.subtotal), tax: round2(x.tax + it.taxAmt), taxable: round2(x.taxable + it.taxable) });
      share.set(bill, round2((share.get(bill) ?? 0) + it.subtotal));
    }
    // A note on one bill credited its rounded total; one over several bills credited each its own lines.
    const single = share.size === 1 && n.items.every((it) => billOf.has(it.invoiceItemId));
    for (const [bill, amount] of share) byBill.set(bill, round2((byBill.get(bill) ?? 0) + (single ? n.totalAmount : amount)));
  }
  return { byItem, byBill, numbers: notes.map((n) => n.number) };
}
type Returned = Awaited<ReturnType<typeof returnedSoFar>>;

/**
 * What each line was really billed at. The amount of a bill made outside the app was typed in by hand and
 * can differ from its lines (a scheme, a discount), so its lines are scaled to add up to that amount.
 */
function billedAmount(inv: Bill, it: Bill["items"][number]): number {
  if (!inv.billedOutside) return it.subtotal;
  const listed = round2(inv.items.reduce((s, x) => s + x.subtotal, 0));
  // Under a rupee apart is only the bill's rounding.
  if (listed <= 0 || Math.abs(listed - inv.totalAmount) < 1) return it.subtotal;
  return round2((it.subtotal * inv.totalAmount) / listed);
}

/** The tax snapshot of a bill line, worked out now for an old line that has none. */
function lineSnapshot(inv: Bill, it: Bill["items"][number]) {
  const rate = it.gstRate ?? it.product.gstRate;
  if (it.taxable != null && it.taxAmt != null) return { rate, taxable: it.taxable, tax: it.taxAmt };
  // Nothing about GST is kept for a bill made outside the app: today's tax type, rate and MRP are used, and the amount already has the tax in it.
  if (inv.billedOutside && it.product.taxMode !== "MRP") {
    const c = computeLine("INCLUSIVE", billedAmount(inv, it), 1, rate, null)!;
    return { rate, taxable: round2(c.gross - c.tax), tax: c.tax };
  }
  const c = computeLine(inv.billedOutside ? "MRP" : (inv.taxMode as TaxMode), it.unitPrice, it.quantity, rate, it.mrp ?? it.product.mrp);
  if (!c) throw new HttpError(409, `${it.product.name} has no MRP, so the GST on its return can't be worked out. Add the MRP under Products.`);
  return { rate, taxable: c.taxable, tax: c.tax };
}

/** Spreads the products asked for over the outlet's bills, newest first, never past what is left on a line. */
function pickLines(bills: Bill[], done: Returned, wanted: OutletCreditInput["items"]): BillCreditInput["items"] {
  const asked = new Map<string, number>();
  for (const w of wanted) asked.set(w.productId, (asked.get(w.productId) ?? 0) + w.quantity);
  const picks: BillCreditInput["items"] = [];
  for (const [productId, quantity] of asked) {
    let left = quantity;
    for (const it of bills.flatMap((b) => b.items)) {
      if (left <= 0) break;
      if (it.productId !== productId) continue;
      const take = Math.min(left, it.quantity - (done.byItem.get(it.id)?.qty ?? 0));
      if (take <= 0) continue;
      picks.push({ invoiceItemId: it.id, quantity: take });
      left -= take;
    }
    if (left > 0) {
      const name = bills.flatMap((b) => b.items).find((it) => it.productId === productId)?.product.name;
      throw new HttpError(400, name ? `${name}: only ${quantity - left} left to return` : "That product is not on this outlet's bills");
    }
  }
  return picks;
}

/**
 * The credit lines and total for the quantities asked. Each line is that share of what was billed; returning
 * the last units takes exactly what is left, so several part returns add up to the bill to the paisa.
 */
function work(bills: Bill[], done: Returned, wanted: BillCreditInput["items"]) {
  const asked = new Map<string, number>();
  for (const w of wanted) asked.set(w.invoiceItemId, (asked.get(w.invoiceItemId) ?? 0) + w.quantity);
  const lines = [...asked].filter(([, q]) => q > 0).map(([invoiceItemId, quantity]) => {
    const inv = bills.find((b) => b.items.some((x) => x.id === invoiceItemId));
    const it = inv?.items.find((x) => x.id === invoiceItemId);
    if (!inv || !it) throw new HttpError(400, "That product is not on this bill");
    const prior = done.byItem.get(it.id) ?? NONE;
    const left = it.quantity - prior.qty;
    if (quantity > left) throw new HttpError(400, `${it.product.name}: only ${left} left to return`);
    const s = lineSnapshot(inv, it);
    const last = quantity === left;
    const billed = billedAmount(inv, it);
    const share = quantity / it.quantity;
    const subtotal = last ? round2(billed - prior.amount) : round2(billed * share);
    // An even number of paise, so CGST and SGST match (the portal insists).
    const taxAmt = last ? round2(s.tax - prior.tax) : round2(2 * round2((s.tax * share) / 2));
    const taxable = last ? round2(s.taxable - prior.taxable) : round2(s.taxable * share);
    return { bill: inv, name: it.product.name, data: { invoiceItemId: it.id, productId: it.productId, quantity, unitPrice: billed === it.subtotal ? it.unitPrice : round2(billed / it.quantity), subtotal, mrp: it.mrp ?? it.product.mrp, hsnCode: it.hsnCode ?? it.product.hsnCode, gstRate: s.rate, taxable, taxAmt } };
  });
  if (lines.length === 0) throw new HttpError(400, "Enter a quantity to return");
  // Per bill: a bill returned in full credits exactly what is left of it, and never more than that.
  const used = bills.filter((b) => lines.some((l) => l.bill === b));
  const amounts = used.map((b) => {
    const remaining = round2(b.totalAmount - (done.byBill.get(b.id) ?? 0));
    const everything = b.items.every((it) => (done.byItem.get(it.id)?.qty ?? 0) + (asked.get(it.id) ?? 0) >= it.quantity);
    const exact = round2(lines.filter((l) => l.bill === b).reduce((s, l) => s + l.data.subtotal, 0));
    return { bill: b, everything, amount: everything ? remaining : Math.min(exact, remaining) };
  });
  const exact = round2(lines.reduce((s, l) => s + l.data.subtotal, 0));
  // Rupees, like the bills; only a hand-typed amount can have paise, and returning all of it credits it exactly.
  const paise = amounts.some((a) => a.everything && !Number.isInteger(a.bill.totalAmount));
  const sum = round2(amounts.reduce((s, a) => s + a.amount, 0));
  const total = paise ? sum : Math.round(sum);
  const tax = round2(lines.reduce((s, l) => s + l.data.taxAmt, 0));
  return { lines, used, amounts, total, tax, taxable: round2(exact - tax), roundOff: round2(total - exact) };
}
type Work = ReturnType<typeof work>;

/** Loads the bills behind a return, one bill's or the outlet's, and works the credit out. */
async function prepare(db: Prisma.TransactionClient, input: CreditNoteInput): Promise<Work> {
  if ("invoiceId" in input) {
    const bills = [await loadBill(db, input.invoiceId)];
    return work(bills, await returnedSoFar(db, bills), input.items);
  }
  const { bills } = await outletBills(db, input.outletId);
  if (bills.length === 0) throw new HttpError(409, "This outlet has no bill to return against");
  const done = await returnedSoFar(db, bills);
  return work(bills, done, pickLines(bills, done, input.items));
}

/**
 * Where the credit goes: each bill the goods came from takes its own share first (in rupees), then the
 * outlet's oldest unpaid bills; the rest stays as outlet credit.
 */
async function allocate(db: Prisma.TransactionClient, w: Work) {
  const used = new Set(w.used.map((b) => b.id));
  const others = await db.invoice.findMany({
    where: { outletId: w.used[0].outletId, id: { notIn: [...used] }, balanceDue: { gt: 0 }, fulfilmentStatus: { not: "CANCELLED" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const open = [...w.used, ...others].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const owed = round2(open.reduce((s, b) => s + Math.max(0, b.balanceDue), 0));
  const taken = new Map<string, number>();
  let left = w.total;
  const take = (b: { id: string; balanceDue: number }, most: number) => {
    const applied = round2(Math.min(left, most, Math.max(0, b.balanceDue) - (taken.get(b.id) ?? 0)));
    if (applied <= 0) return;
    taken.set(b.id, round2((taken.get(b.id) ?? 0) + applied));
    left = round2(left - applied);
  };
  for (const a of w.amounts) take(a.bill, a.everything ? a.amount : Math.round(a.amount));
  for (const b of open) take(b, left);
  const parts = open.filter((b) => taken.has(b.id)).map((b) => ({ id: b.id, number: b.invoiceNumber, applied: taken.get(b.id)!, balanceDue: round2(b.balanceDue - taken.get(b.id)!), paidAmount: b.paidAmount }));
  return { parts, owed, creditBalance: left };
}

async function nextSeq(db: Prisma.TransactionClient) {
  const top = await db.creditNote.aggregate({ _max: { seq: true } });
  return Math.max(CREDIT_FIRST, (top._max.seq ?? 0) + 1);
}

/** The bill's lines with what can still be returned on each. */
export async function returnable(invoiceId: string): Promise<ReturnableDTO> {
  await requireCreditNotes();
  const inv = await loadBill(prisma, invoiceId);
  const done = await returnedSoFar(prisma, [inv]);
  return {
    invoiceId: inv.id, invoiceNumber: inv.invoiceNumber!, outletName: inv.outlet.name, totalAmount: inv.totalAmount, balanceDue: inv.balanceDue,
    existing: done.numbers,
    items: inv.items.map((it) => ({ invoiceItemId: it.id, name: it.product.name, quantity: it.quantity, returned: done.byItem.get(it.id)?.qty ?? 0, unitPrice: round2(billedAmount(inv, it) / it.quantity), gstRate: it.gstRate ?? it.product.gstRate })),
  };
}

/** Every product on the outlet's bills, with what can still be returned of it, in product order. */
export async function outletReturnable(outletId: string): Promise<OutletReturnableDTO> {
  await requireCreditNotes();
  const outlet = await prisma.outlet.findUnique({ where: { id: outletId }, select: { id: true, name: true } });
  if (!outlet) throw new HttpError(404, "Outlet not found");
  const [{ bills, skipped }, owed] = await Promise.all([
    outletBills(prisma, outletId),
    prisma.invoice.aggregate({ where: { outletId, balanceDue: { gt: 0 }, fulfilmentStatus: { not: "CANCELLED" } }, _sum: { balanceDue: true } }),
  ]);
  const done = await returnedSoFar(prisma, bills);
  const products = new Map<string, { code: number; billIds: Set<string>; row: OutletReturnableDTO["products"][number] }>();
  for (const b of bills) {
    for (const it of b.items) {
      const price = round2(billedAmount(b, it) / it.quantity);
      const x = products.get(it.productId) ?? { code: it.product.productCode, billIds: new Set<string>(), row: { productId: it.productId, name: it.product.name, quantity: 0, returned: 0, bills: 0, minPrice: price, maxPrice: price } };
      x.billIds.add(b.id);
      x.row.quantity += it.quantity;
      x.row.returned += done.byItem.get(it.id)?.qty ?? 0;
      x.row.bills = x.billIds.size;
      x.row.minPrice = Math.min(x.row.minPrice, price);
      x.row.maxPrice = Math.max(x.row.maxPrice, price);
      products.set(it.productId, x);
    }
  }
  return {
    outletId, outletName: outlet.name, balanceDue: round2(owed._sum.balanceDue ?? 0), bills: bills.length, outside: bills.filter((b) => b.billedOutside).length, skipped,
    products: [...products.values()].sort((a, b) => a.code - b.code).map((x) => x.row),
  };
}

/** What a return would do, without saving anything. */
export async function previewCreditNote(input: CreditNoteInput): Promise<CreditPreviewDTO> {
  await requireCreditNotes();
  const w = await prepare(prisma, input);
  const a = await allocate(prisma, w);
  // For one bill, that bill's balance; across bills, what the outlet owes on all its open bills.
  const one = "invoiceId" in input ? w.used[0] : null;
  const own = one && a.parts.find((p) => p.id === one.id);
  return {
    number: `${CREDIT_PREFIX}-${await nextSeq(prisma)}`, total: w.total, taxable: w.taxable, tax: w.tax, roundOff: w.roundOff,
    lines: w.lines.map((l) => ({ invoiceNumber: l.bill.invoiceNumber!, name: l.name, quantity: l.data.quantity, unitPrice: l.data.unitPrice, amount: l.data.subtotal, outside: l.bill.billedOutside })),
    balanceBefore: one ? one.balanceDue : a.owed,
    balanceAfter: one ? (own ? own.balanceDue : one.balanceDue) : round2(a.owed - (w.total - a.creditBalance)),
    others: a.parts.filter((p) => p.id !== one?.id).map((p) => ({ invoiceNumber: p.number ?? "Unbilled order", applied: p.applied })),
    creditBalance: a.creditBalance,
  };
}

export async function createCreditNote(input: CreditNoteInput, user: AuthUser): Promise<CreditNoteDTO> {
  const id = await prisma.$transaction(async (tx) => {
    await requireCreditNotes(tx);
    // One credit note at a time: numbering, quantities left and balances all depend on it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('credit_series'))`;
    const outletId = "invoiceId" in input ? (await lockInvoice(tx, input.invoiceId)).outletId : input.outletId;
    // Same lock as balance corrections and cheque bounces.
    await tx.$queryRaw`SELECT "id" FROM "Outlet" WHERE "id" = ${outletId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "outletId" = ${outletId} AND "fulfilmentStatus" <> 'CANCELLED' FOR UPDATE`;
    // Read only now, with every bill locked, so nothing can be cancelled or credited in between.
    const w = await prepare(tx, input);
    if (w.total <= 0) throw new HttpError(400, "Nothing left to credit");
    const a = await allocate(tx, w);
    // The note hangs on the newest bill it takes from; each line knows its own bill.
    const inv = w.used[0];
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
        placeOfSupply: placeOf(inv), buyerGstin: (inv.outlet.gstNumber ?? "").trim().toUpperCase() || null,
        createdById: user.id, createdByName: user.name,
        items: { create: w.lines.map((l) => l.data) },
      },
    });

    if (input.restock) {
      const back = new Map<string, number>();
      for (const l of w.lines) back.set(l.data.productId, (back.get(l.data.productId) ?? 0) + l.data.quantity);
      for (const [id, quantity] of back) await tx.product.update({ where: { id }, data: { stockQty: { increment: quantity } } });
      await tx.stockMovement.createMany({
        data: w.lines.map((l) => ({ productId: l.data.productId, change: l.data.quantity, type: "ADJUST" as const, reason: `Sales return ${number} (${l.bill.invoiceNumber})`, invoiceId: l.bill.id, staffId: user.id })),
      });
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
  const byItem = await billsByItem(rows.flatMap((n) => n.items.map((i) => i.invoiceItemId)));
  // The same product taken from several bills reads as one.
  const summary = (items: (typeof rows)[number]["items"]) => {
    const qty = new Map<string, number>();
    for (const i of items) qty.set(i.product.name, (qty.get(i.product.name) ?? 0) + i.quantity);
    return [...qty].map(([name, q]) => `${q} × ${name}`).join(", ");
  };
  return rows.map((n) => ({
    id: n.id, number: n.number, noteDate: n.noteDate.toISOString(), invoiceId: n.invoiceId,
    invoiceNumber: billsOf(n.items, byItem).map((b) => b.invoiceNumber).join(", ") || (n.invoice.invoiceNumber ?? ""),
    outletName: n.outlet.name, gstin: n.buyerGstin, reason: n.reason, restocked: n.restocked, totalAmount: n.totalAmount, creditBalance: n.creditBalance,
    summary: summary(n.items),
    irnStatus: n.irnStatus, irn: n.irn, irnError: n.irnError, irnTest: n.irnTest,
  }));
}

/** Refuses to cancel or reverse a bill that has a credit note against it. */
export async function assertNoCreditNotes(db: Prisma.TransactionClient, invoiceId: string) {
  if (!(await creditNotesReady(db))) return;
  // A note over several bills hangs on one of them, so the lines are checked as well.
  const items = await db.invoiceItem.findMany({ where: { invoiceId }, select: { id: true } });
  const n = await db.creditNote.findFirst({ where: { OR: [{ invoiceId }, { items: { some: { invoiceItemId: { in: items.map((i) => i.id) } } } }] }, select: { number: true } });
  if (n) throw new HttpError(409, `Credit note ${n.number} is made against this bill, so it can't be cancelled or corrected`);
}

