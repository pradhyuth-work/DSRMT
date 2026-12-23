// Returns across an outlet's bills, end to end on a throwaway database (never run against the live one):
// DATABASE_URL must point at localhost with supabase/migrations applied.
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma";
import { round2 } from "../lib/money";
import { computeLine } from "../lib/gst";
import { assertNoCreditNotes, createCreditNote, outletReturnable, previewCreditNote, returnable } from "../lib/credit-notes";
import { creditNotePdf, creditNotePrintHtml } from "../lib/credit-note-doc";
import { buildCreditEinvoice } from "../lib/credit-note-einvoice";
import { buildReports } from "../lib/reports";
import { creditLines, loadCreditNotes } from "../lib/tax-reports";
import type { AuthUser } from "../lib/types";

if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local test database only");

async function main() {
  const tag = Date.now().toString(36);
  const staff = await prisma.staff.create({ data: { name: "Admin", phone: "9", role: "admin", username: `a${tag}` } });
  const user = { id: staff.id, name: "Admin", role: "admin" } as AuthUser;
  const top = (await prisma.product.aggregate({ _max: { productCode: true } }))._max.productCode ?? 0;
  const mk = (i: number, name: string, unitPrice: number, mrp: number) => prisma.product.create({ data: { productCode: top + i, name: `${name} ${tag}`, unitPrice, mrp, hsnCode: "24022090", gstRate: 40, stockQty: 1000 } });
  const lights = await mk(1, "Lights", 306.86, 340), red = await mk(2, "Red", 151.33, 170);
  const outlet = (name: string, gst: string | null) => prisma.outlet.create({ data: { name: `${name} ${tag}`, phone: "1", address: "12 Main Rd", city: "Bengaluru", pincode: "560077", gstNumber: gst } });
  const shop = await outlet("Shop", "29ABCDE1234F1Z5"), other = await outlet("Other", null);
  let n = 0;
  const bill = async (outletId: string, day: number, items: [typeof lights, number, number][], extra: Record<string, unknown> = {}) => {
    const lines = items.map(([p, quantity, unitPrice]) => {
      const c = computeLine("MRP", unitPrice, quantity, 40, p.mrp)!;
      return { productId: p.id, quantity, unitPrice, subtotal: round2(unitPrice * quantity), mrp: p.mrp, hsnCode: p.hsnCode, gstRate: 40, taxable: c.taxable, taxAmt: c.tax };
    });
    const total = Math.round(lines.reduce((s, l) => s + l.subtotal, 0));
    const at = new Date(Date.UTC(2026, 11, day));
    return prisma.invoice.create({ data: { invoiceNumber: `T${tag} ${++n}`, outletId, staffId: staff.id, totalAmount: total, balanceDue: total, fulfilmentStatus: "DISPATCHED", billedAt: at, createdAt: at, items: { create: lines }, ...extra } });
  };
  const b1 = await bill(shop.id, 1, [[lights, 10, 300.15], [red, 5, 150.4]]);
  const b2 = await bill(shop.id, 8, [[lights, 6, 306.86]]);
  const b3 = await bill(shop.id, 15, [[lights, 4, 310.33], [red, 3, 151.33]], { balanceDue: 0, paidAmount: 1695, status: "PAID" });
  await bill(shop.id, 2, [[lights, 50, 300]], { billedOutside: true, balanceDue: 0, paidAmount: 15000, status: "PAID" });
  await bill(shop.id, 3, [[lights, 50, 300]], { fulfilmentStatus: "CANCELLED" });
  const foreign = await bill(other.id, 4, [[lights, 9, 300]]);

  const owes = async () => round2((await prisma.invoice.findMany({ where: { outletId: shop.id, fulfilmentStatus: { not: "CANCELLED" } } })).reduce((s, b) => s + b.balanceDue, 0));
  const r = await outletReturnable(shop.id);
  assert.equal(r.bills, 3); assert.equal(r.skipped, 1);
  assert.deepEqual(r.products.map((p) => [p.productId, p.quantity, p.returned, p.bills]), [[lights.id, 20, 0, 3], [red.id, 8, 0, 2]]);

  // 12 Lights = 4 from bill 3, 6 from bill 2, 2 from bill 1, each at its own price.
  const ask = { outletId: shop.id, items: [{ productId: lights.id, quantity: 12 }, { productId: red.id, quantity: 1 }], reason: "Unsold", restock: true };
  const before = await owes();
  const p = await previewCreditNote(ask);
  assert.deepEqual(p.lines.map((l) => [l.invoiceNumber, l.quantity, l.amount]), [[b3.invoiceNumber, 4, 1241.32], [b2.invoiceNumber, 6, 1841.16], [b1.invoiceNumber, 2, 600.3], [b3.invoiceNumber, 1, 151.33]]);
  assert.equal(p.total, 3834); assert.equal(p.balanceBefore, before); assert.equal(p.balanceAfter, before - 3834); assert.equal(p.creditBalance, 0);
  assert.equal(round2(p.taxable + p.tax + p.roundOff), p.total);
  const note = await createCreditNote(ask, user);
  assert.equal(note.totalAmount, 3834); assert.equal(note.number, p.number);
  assert.equal(note.invoiceNumber, [b1, b2, b3].map((b) => b.invoiceNumber).join(", "));
  assert.equal(await owes(), before - 3834, "what the shop owes drops by exactly the credit");
  assert.ok((await prisma.invoice.findMany({ where: { outletId: shop.id } })).every((b) => Number.isInteger(b.balanceDue) && b.balanceDue >= 0));
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: lights.id } })).stockQty, 1012);

  // Those units can't be returned again, from the shop or from any one bill.
  assert.deepEqual((await outletReturnable(shop.id)).products.map((x) => x.returned), [12, 1]);
  assert.equal((await returnable(b2.id)).items[0].returned, 6);
  await assert.rejects(createCreditNote({ ...ask, items: [{ productId: lights.id, quantity: 9 }] }, user), /only 8 left/);
  await assert.rejects(createCreditNote({ ...ask, outletId: other.id, items: [{ productId: red.id, quantity: 1 }] }, user), /not on this outlet/);
  for (const b of [b1, b2, b3]) await assert.rejects(prisma.$transaction((tx) => assertNoCreditNotes(tx, b.id)), /Credit note/);
  await prisma.$transaction((tx) => assertNoCreditNotes(tx, foreign.id));

  // One-bill returns still work after it; two at once can't both take the last units.
  await createCreditNote({ invoiceId: b1.id, items: [{ invoiceItemId: (await returnable(b1.id)).items.find((i) => i.name === lights.name)!.invoiceItemId, quantity: 3 }], reason: "Damaged", restock: false }, user);
  const race = await Promise.allSettled([1, 2].map(() => createCreditNote({ ...ask, items: [{ productId: lights.id, quantity: 5 }] }, user)));
  assert.deepEqual(race.map((x) => x.status).sort(), ["fulfilled", "rejected"]);

  // Everything back: all notes together credit the bills in full (within the rounding of each note), the rest is outlet credit.
  const last = await createCreditNote({ ...ask, items: [{ productId: red.id, quantity: 7 }] }, user);
  assert.ok(last.creditBalance > 0);
  const notes = await prisma.creditNote.findMany({ where: { outletId: shop.id }, include: { items: true } });
  const billed = b1.totalAmount + b2.totalAmount + b3.totalAmount, credited = notes.reduce((s, x) => s + x.totalAmount, 0);
  assert.ok(Math.abs(billed - credited) <= 2, `billed ${billed}, credited ${credited}`);
  assert.equal(await owes(), 0);
  const items = await prisma.invoiceItem.findMany({ where: { invoiceId: { in: [b1.id, b2.id, b3.id] } } });
  const tot = (k: "subtotal" | "taxAmt") => round2(notes.flatMap((x) => x.items).reduce((s, i) => s + i[k], 0));
  assert.equal(tot("subtotal"), round2(items.reduce((s, i) => s + i.subtotal, 0)));
  assert.equal(tot("taxAmt"), round2(items.reduce((s, i) => s + i.taxAmt!, 0)));

  // Ledger, printed note, e-invoice and GST report.
  const ledger = (await buildReports()).outletLedgers.find((l) => l.outletId === shop.id)!;
  assert.ok(ledger.entries.some((e) => e.reference === note.number && e.description.includes(b2.invoiceNumber!)));
  const html = await creditNotePrintHtml(note.id);
  for (const b of [b1, b2, b3]) assert.ok(html.includes(`INVOICE ${b.invoiceNumber} dated`));
  const { doc } = await buildCreditEinvoice(note.id);
  assert.equal((doc.RefDtls as { PrecDocDtls: unknown[] }).PrecDocDtls.length, 3);
  assert.equal((doc as unknown as { ValDtls: { TotInvVal: number } }).ValDtls.TotInvVal, 3834);
  const month = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const gst = creditLines((await loadCreditNotes(month)).filter((x) => x.id === note.id));
  assert.equal(round2(-gst.reduce((s, l) => s + l.total, 0)), 3834.11);
  const pdf = await creditNotePdf(note.id);
  if (process.env.PDF_OUT) (await import("node:fs")).writeFileSync(process.env.PDF_OUT, pdf.pdf);
  console.log("returns across bills: ok");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
