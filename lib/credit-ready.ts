import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

let ready = false;
/**
 * Whether the credit note tables exist yet (migration 0033). The rest of the app asks this before touching
 * them, so bills, ledgers, reports and backups keep working if the code is deployed before the SQL is run.
 */
export async function creditNotesReady(db: Prisma.TransactionClient = prisma): Promise<boolean> {
  if (ready) return true;
  const rows = await db.$queryRaw<{ ok: boolean }[]>`SELECT to_regclass('"CreditNote"') IS NOT NULL AS ok`;
  ready = rows[0]?.ok === true;
  return ready;
}

export interface CreditedBill { id: string; invoiceNumber: string | null; billedAt: Date | null; createdAt: Date }

/** The bill each credited line came from, by invoice item id. A credit note can take goods from several bills of one outlet. */
export async function billsByItem(invoiceItemIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, CreditedBill>> {
  if (invoiceItemIds.length === 0) return new Map();
  const rows = await db.invoiceItem.findMany({
    where: { id: { in: [...new Set(invoiceItemIds)] } },
    select: { id: true, invoice: { select: { id: true, invoiceNumber: true, billedAt: true, createdAt: true } } },
  });
  return new Map(rows.map((r) => [r.id, r.invoice]));
}

/** The different bills behind a note's lines, oldest first. */
export function billsOf(items: { invoiceItemId: string }[], byItem: Map<string, CreditedBill>): CreditedBill[] {
  const bills = new Map<string, CreditedBill>();
  for (const it of items) { const b = byItem.get(it.invoiceItemId); if (b) bills.set(b.id, b); }
  return [...bills.values()].sort((a, b) => (a.billedAt ?? a.createdAt).getTime() - (b.billedAt ?? b.createdAt).getTime());
}
