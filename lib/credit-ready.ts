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
