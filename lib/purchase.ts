import { round2 } from "@/lib/money";
import { computeLine, evenTax, type TaxMode } from "@/lib/gst";

/** Purchase-line arithmetic, shared by the inwarding form and the server so both show the same figures. */

export type QtyUnit = "M" | "PACK" | "PCS";
/** A GPI brand code as printed on its bills, e.g. CIG0002051. */
export const GPI_CODE = /^CIG\d{7}$/;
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

/**
 * Null until every figure the line needs is there and valid. total is the price of the whole
 * quantity as typed (before or including GST, per the bill's mode); mrp is per pack (per piece for PCS).
 * EXCLUSIVE with an mrp is the cigarette supplier's way: GST is worked on the MRP (as in MRP mode) and
 * added on top of the typed price.
 * rate is the price of one M (one piece for PCS), kept so the next bill can be prefilled.
 */
export function purchaseLine(input: {
  mode: TaxMode; quantity: number; unit: QtyUnit; sticksPerPack: number; total: number; gstRate: number; mrp: number | null;
}): (PurchaseFigures & { rate: number; rateUnit: QtyUnit }) | null {
  const { mode, quantity, unit, sticksPerPack, total, gstRate, mrp } = input;
  if (!(quantity > 0) || (unit !== "PCS" && !(sticksPerPack >= 1)) || !(total > 0) || !(gstRate >= 0)) return null;
  const { packs, milles } = convertQty(quantity, unit, sticksPerPack);
  if (packs === null) return null;
  const mrpValue = mrp ? round2(mrp * packs) : null;
  let c = computeLine(mode, round2(total), 1, gstRate, mrpValue);
  if (mode === "EXCLUSIVE" && mrpValue) {
    const taxable = round2((mrpValue * 100) / (100 + gstRate));
    const tax = evenTax(taxable, gstRate);
    c = { taxable, tax, gross: round2(round2(total) + tax) };
  }
  if (!c) return null;
  const rate = Math.round((total / (milles ?? packs)) * 1e4) / 1e4;
  return { packs, taxable: c.taxable, tax: c.tax, amount: c.gross, rate, rateUnit: unit === "PCS" ? "PCS" : "M" };
}

/** A past line's price as a rate per M (per piece for PCS). Older lines may be priced per pack. */
export function ratePerBase(line: { price: number; priceUnit: QtyUnit; sticksPerPack: number }): number {
  return line.priceUnit === "PACK" ? (line.price * STICKS_PER_M) / line.sticksPerPack : line.price;
}

/** The total a rate comes to for this quantity; null when the quantity isn't usable. */
export function totalAtRate(rate: number, quantity: number, unit: QtyUnit, sticksPerPack: number): number | null {
  if (!(quantity > 0) || (unit !== "PCS" && !(sticksPerPack >= 1))) return null;
  const { packs, milles } = convertQty(quantity, unit, sticksPerPack);
  return packs === null ? null : round2(rate * (milles ?? packs));
}

/** Indian financial year of a "YYYY-MM-DD" date, as "2026-27". */
export function financialYear(date: string): string {
  const [y, m] = date.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}
