import { round2 } from "@/lib/money";
import { computeLine, type TaxMode } from "@/lib/gst";

/** Purchase-line arithmetic, shared by the inwarding form and the server so both show the same figures. */

export type QtyUnit = "M" | "PACK";
/** 1 M = 1000 sticks. */
const STICKS_PER_M = 1000;

/** Packs for stock and the quantity in M. packs is null when the quantity isn't a whole number of packs. */
export function convertQty(quantity: number, unit: QtyUnit, sticksPerPack: number): { packs: number | null; milles: number } {
  const exact = unit === "PACK" ? quantity : (quantity * STICKS_PER_M) / sticksPerPack;
  const packs = Math.round(exact);
  return {
    packs: packs >= 1 && Math.abs(exact - packs) < 0.001 ? packs : null,
    milles: unit === "M" ? quantity : (quantity * sticksPerPack) / STICKS_PER_M,
  };
}

export interface PurchaseFigures {
  packs: number;
  taxable: number;
  tax: number;
  amount: number;
}

/** Null until every figure the line needs is there and valid. mrp is per pack. */
export function purchaseLine(input: {
  mode: TaxMode; quantity: number; unit: QtyUnit; sticksPerPack: number; pricePerM: number; gstRate: number; mrp: number | null;
}): PurchaseFigures | null {
  const { mode, quantity, unit, sticksPerPack, pricePerM, gstRate, mrp } = input;
  if (!(quantity > 0) || !(sticksPerPack >= 1) || !(pricePerM > 0) || !(gstRate >= 0)) return null;
  const { packs, milles } = convertQty(quantity, unit, sticksPerPack);
  if (packs === null) return null;
  // Worked on the line's total value, so the per-M price is never rounded to a per-pack price first.
  const c = computeLine(mode, round2(pricePerM * milles), 1, gstRate, mrp ? round2(mrp * packs) : null);
  return c ? { packs, taxable: c.taxable, tax: c.tax, amount: c.gross } : null;
}

/** Indian financial year of a "YYYY-MM-DD" date, as "2026-27". */
export function financialYear(date: string): string {
  const [y, m] = date.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}
