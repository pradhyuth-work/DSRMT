import { round2 } from "@/lib/money";
import { computeLine, type TaxMode } from "@/lib/gst";

/** Purchase-line arithmetic, shared by the inwarding form and the server so both show the same figures. */

export type QtyUnit = "M" | "PACK" | "PCS";
/** 1 M = 1000 sticks. */
const STICKS_PER_M = 1000;

/** Confectionery bought and sold by the piece: no sticks, packs or M. */
export const isPieceItem = (name: string) => /\b(imli|lemon)/i.test(name);

export const UNIT_LABEL: Record<QtyUnit, string> = { M: "M", PACK: "packs", PCS: "pcs" };
const PER_LABEL: Record<QtyUnit, string> = { M: "M", PACK: "pack", PCS: "pc" };
export const perLabel = (u: QtyUnit) => PER_LABEL[u];

/**
 * Stock units (packs, or pieces) and the quantity in M (null for pieces). packs is null when the
 * quantity isn't a whole number.
 */
export function convertQty(quantity: number, unit: QtyUnit, sticksPerPack: number): { packs: number | null; milles: number | null } {
  const exact = unit === "M" ? (quantity * STICKS_PER_M) / sticksPerPack : quantity;
  const packs = Math.round(exact);
  return {
    packs: packs >= 1 && Math.abs(exact - packs) < 0.001 ? packs : null,
    milles: unit === "PCS" ? null : unit === "M" ? quantity : (quantity * sticksPerPack) / STICKS_PER_M,
  };
}

export interface PurchaseFigures {
  packs: number;
  taxable: number;
  tax: number;
  amount: number;
}

/** Null until every figure the line needs is there and valid. mrp is per pack (per piece for PCS). */
export function purchaseLine(input: {
  mode: TaxMode; quantity: number; unit: QtyUnit; sticksPerPack: number; price: number; priceUnit: QtyUnit; gstRate: number; mrp: number | null;
}): PurchaseFigures | null {
  const { mode, quantity, unit, sticksPerPack, price, priceUnit, gstRate, mrp } = input;
  // Pieces are priced by the piece; cigarettes by M or pack. The two never mix.
  if ((unit === "PCS") !== (priceUnit === "PCS")) return null;
  if (!(quantity > 0) || (unit !== "PCS" && !(sticksPerPack >= 1)) || !(price > 0) || !(gstRate >= 0)) return null;
  const { packs, milles } = convertQty(quantity, unit, sticksPerPack);
  if (packs === null) return null;
  // Worked on the line's total value, so a per-M price is never rounded to a per-pack price first.
  const value = round2(price * (priceUnit === "M" ? milles! : packs));
  const c = computeLine(mode, value, 1, gstRate, mrp ? round2(mrp * packs) : null);
  return c ? { packs, taxable: c.taxable, tax: c.tax, amount: c.gross } : null;
}

/** Indian financial year of a "YYYY-MM-DD" date, as "2026-27". */
export function financialYear(date: string): string {
  const [y, m] = date.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}
