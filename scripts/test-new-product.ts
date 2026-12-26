// New products brought in by a purchase bill, at inwarding and when editing a saved bill, end to end on a
// throwaway database (never run against the live one): DATABASE_URL must point at localhost with
// supabase/migrations applied.
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma";
import { signToken } from "../lib/auth";
import { parseBill } from "../lib/bill-parse";
import { POST as inward } from "../app/api/products/bulk-receive/route";
import { PUT as editBill } from "../app/api/purchases/[id]/route";
import { GET as gpiCodes } from "../app/api/products/gpi-codes/route";
import type { GpiCodeDTO } from "../lib/types";

if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local test database only");

async function main() {
  const tag = Date.now().toString(36).toUpperCase();
  // GPI codes all start CIG000; 7xxx and 8xxx are used by none of the built-in ones.
  const digits = String(Date.now()).slice(-3);
  const code1 = `CIG0007${digits}`, code2 = `CIG0008${digits}`;
  const staff = await prisma.staff.create({ data: { name: "Admin", phone: "9", role: "admin", username: `np${tag}` } });
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${signToken(staff)}` };
  const call = async (r: Response) => ({ status: r.status, body: await r.json() });
  const post = (body: unknown) => inward(new Request("http://x", { method: "POST", headers, body: JSON.stringify(body) })).then(call);
  const put = (id: string, body: unknown) => editBill(new Request("http://x", { method: "PUT", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) }).then(call);
  const stock = async (name: string) => (await prisma.product.findUnique({ where: { name } }))?.stockQty;

  const head = { supplierName: "Godfrey Phillips", supplierGstin: "29AAACG0000A1Z5", invoiceDate: "2026-12-01", priceMode: "EXCLUSIVE" };
  const A = `New A ${tag}`, B = `New B ${tag}`, C = `New C ${tag}`;
  const row = (name: string, code?: string) => ({
    name, quantity: 10, unit: "M", total: 100000, sticksPerPack: 20, hsnCode: "24022090", gstRate: 40, mrp: 340,
    newProduct: { name, unitPrice: 300, mrp: 340, hsnCode: "24022090", gpiCode: code },
  });

  // Inwarding: the product, its details and its packs all arrive with the bill.
  let r = await post({ ...head, invoiceNo: `N1${tag}`, rows: [row(A, code1)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = await prisma.product.findUniqueOrThrow({ where: { name: A } });
  assert.deepEqual([a.stockQty, a.mrp, a.hsnCode, a.gstRate, a.sticksPerPack, a.unitPrice], [500, 340, "24022090", 40, 20, 300]);

  // The saved code is what the next scanned bill is read with.
  const codes = (await (await gpiCodes(new Request("http://x", { headers }))).json()) as GpiCodeDTO[];
  const mine = codes.find((c) => c.code === code1)!;
  assert.equal(mine.product, A);
  const text = `1 ${code1} SOMETHING 24022090 12.000 M 9,000.00 1,08,000.00`;
  assert.equal(parseBill(text, [A], { [code1]: { product: A, sticksPerPack: 20 } }).lines[0].productName, A);
  const unknown = parseBill(text, [A]).lines[0];
  assert.deepEqual([unknown.productName, unknown.gpiCode, unknown.milles], [null, code1, 12]);

  // Refusals leave nothing behind.
  const count = await prisma.product.count();
  for (const [bad, why] of [
    [row(A.toLowerCase()), /already in the product list/], [row(B, code1), /already belongs to/], [row(B, "CIG12"), /7 digits/],
    [{ ...row(B), newProduct: undefined }, /isn't in the product list/],
    [{ ...row(B), newProduct: { ...row(B).newProduct, mrp: 0 } }, /MRP/],
    [{ ...row(B), newProduct: { ...row(B).newProduct, hsnCode: "" } }, /HSN/],
  ] as const) {
    r = await post({ ...head, invoiceNo: `BAD${tag}`, rows: [row(C), bad] });
    assert.ok(r.status >= 400, `should refuse ${why}`);
    assert.match(JSON.stringify(r.body), why);
  }
  assert.equal(await prisma.product.count(), count);

  // Editing a saved bill: a new product and an existing one join it; the line already there is untouched.
  const bill = await prisma.purchase.findFirstOrThrow({ where: { invoiceNo: `N1${tag}` }, include: { lines: true } });
  const old = bill.lines[0];
  const keep = { id: old.id, productId: a.id, sticksPerPack: 20, quantity: 10, unit: "M", total: 100000, gstRate: 40, mrp: 340 };
  const added = { newProduct: row(B, code2).newProduct, sticksPerPack: 10, quantity: 2, unit: "M", total: 5000, gstRate: 40, mrp: 170 };
  const edit = { ...head, invoiceNo: bill.invoiceNo, knownLineIds: [old.id], lines: [keep, added] };
  r = await put(bill.id, { ...edit, lines: [keep, { ...added, newProduct: row(A).newProduct }] });
  assert.equal(r.status, 409);
  r = await put(bill.id, edit);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([await stock(A), await stock(B)], [500, 200]);
  const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: bill.id, product: { name: B } } });
  assert.deepEqual([line.hsnCode, line.mrp, line.packs, line.taxable], ["24022090", 170, 200, 24285.71]);
  // Saving the same edit twice doesn't add it twice.
  r = await put(bill.id, edit);
  assert.ok(r.status >= 400);
  assert.equal(await stock(B), 200);
  console.log("new products on purchase bills: all checks passed");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
