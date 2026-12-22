import type { Prisma } from "@prisma/client";

/**
 * Entry numbers (MTP-0001, ...; MTP = MT purchase) for recorded supplier bills, in the order they were recorded.
 * Kept in AppSetting under "purchase_entry:<purchase id>", so no schema change is needed. A deleted bill
 * keeps its entry, so its number is never handed out again.
 */
const PREFIX = "purchase_entry:";
const format = (n: number) => `MTP-${String(n).padStart(4, "0")}`;

async function saved(tx: Prisma.TransactionClient) {
  const rows = await tx.appSetting.findMany({ where: { key: { startsWith: PREFIX } } });
  return new Map(rows.map((r) => [r.key.slice(PREFIX.length), Number(r.value)]));
}

/** Purchase id to entry number, numbering any bill that has none yet (oldest first). */
export async function purchaseEntryNos(tx: Prisma.TransactionClient): Promise<Map<string, string>> {
  // One numbering at a time, so two saves can't take the same number.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('purchase_entry'))`;
  const numbers = await saved(tx);
  const all = await tx.purchase.findMany({ select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  let last = Math.max(0, ...numbers.values());
  const fresh = all.filter((p) => !numbers.has(p.id)).map((p) => ({ id: p.id, n: ++last }));
  if (fresh.length) {
    await tx.appSetting.createMany({ data: fresh.map((f) => ({ key: PREFIX + f.id, value: String(f.n) })) });
    for (const f of fresh) numbers.set(f.id, f.n);
  }
  return new Map([...numbers].map(([id, n]) => [id, format(n)]));
}
