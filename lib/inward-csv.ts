/** Rows for the full inward history download: every time stock came in, plus the changes made
 * to purchase bills afterwards, with the bill's figures where there is a priced bill. */

export interface InwardMovement {
  createdAt: Date;
  productId: string;
  productName: string;
  change: number;
  type: string;
  reason: string | null;
  supplierRef: string | null;
  staffName: string;
}

export interface InwardBillLine {
  /** "<bill no> · <supplier>", the reference written on the stock entry. */
  ref: string;
  productId: string;
  billDate: Date;
  price: number;
  priceUnit: string;
  taxable: number;
  taxAmt: number;
  amount: number;
}

export const INWARD_HEADER = [
  "Date", "Type", "Product", "Quantity", "Bill / Supplier Ref", "Details", "Entered By",
  "Bill Date", "Rate", "Rate Per", "Taxable", "GST", "Bill Line Amount",
];

function typeLabel(m: InwardMovement): string {
  if (m.type === "RECEIVE") return "Received";
  if (m.type === "CANCEL_RETURN") return "Cancelled bill return";
  if (m.type === "AGENT_ISSUE") return "Agent return";
  if (m.reason?.startsWith("Purchase entry")) return "Bill correction";
  if (m.reason?.startsWith("Sales return")) return "Sales return";
  return "Stock adjustment";
}

/** `movements` must be oldest first and unfiltered by date, so that each bill line is claimed by
 * the entry that first brought it in; `from`/`to` are applied afterwards. Newest row first. */
export function inwardRows(movements: InwardMovement[], lines: InwardBillLine[], from?: Date, to?: Date) {
  const waiting = new Map<string, InwardBillLine[]>();
  for (const l of lines) {
    const key = `${l.ref}|${l.productId}`;
    waiting.set(key, [...(waiting.get(key) ?? []), l]);
  }
  const india = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  return movements
    .map((m) => {
      const line = m.change > 0 && m.supplierRef ? waiting.get(`${m.supplierRef}|${m.productId}`)?.shift() : undefined;
      return { m, line };
    })
    .filter(({ m }) => (!from || m.createdAt >= from) && (!to || m.createdAt <= to))
    .reverse()
    .map(({ m, line }) => [
      india(m.createdAt),
      typeLabel(m),
      m.productName,
      m.change,
      m.supplierRef ?? "",
      m.reason ?? "",
      m.staffName,
      line ? line.billDate.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : "",
      line?.price ?? "",
      line?.priceUnit ?? "",
      line?.taxable ?? "",
      line?.taxAmt ?? "",
      line?.amount ?? "",
    ]);
}
