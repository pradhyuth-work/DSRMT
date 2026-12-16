import { round2 } from "./money";
import type { LedgerEntry } from "./types";

/** Ledger lines for balance adjustments (bounce charges and manual corrections), shared by every
 * ledger so no view can carry a balance change that it doesn't list. A positive delta is a debit
 * (they owe more); a negative one is a credit. */
export function adjustmentRows(
  adjustments: { createdAt: Date; delta: number; mode: string; reason: string }[],
): Omit<LedgerEntry, "runningBalance">[] {
  return adjustments.map((a) => {
    const bounce = a.reason.startsWith("Cheque bounce charge");
    return {
      date: a.createdAt.toISOString(),
      type: "ADJUSTMENT" as const,
      reference: bounce ? "Bounce charge" : "Correction",
      description: bounce ? a.reason : `Balance ${a.mode === "set" ? "set" : "adjusted"} — ${a.reason}`,
      debit: a.delta > 0 ? round2(a.delta) : 0,
      credit: a.delta < 0 ? round2(-a.delta) : 0,
    };
  });
}
