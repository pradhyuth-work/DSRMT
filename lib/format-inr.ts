/** Rupee formatting for invoices: Indian digit grouping (30,93,654.00) and amount in words. */

/** 2093654.5 -> "20,93,654.50" */
export function inr2(n: number): string {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 28540 -> "28,540" */
export function inrInt(n: number): string {
  return n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
  "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below100(n: number): string {
  return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
}

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} Hundred`);
  if (r) parts.push((h ? "and " : "") + below100(r));
  return parts.join(" ");
}

/** 3093654 -> "Rupees Thirty Lakh Ninety-Three Thousand Six Hundred and Fifty-Four Only" (crore/lakh system). */
export function rupeesInWords(amount: number): string {
  const total = Math.round(Math.abs(amount) * 100);
  const rupees = Math.floor(total / 100);
  const paise = total % 100;
  const crore = Math.floor(rupees / 1e7);
  const lakh = Math.floor((rupees % 1e7) / 1e5);
  const thousand = Math.floor((rupees % 1e5) / 1e3);
  const rest = rupees % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest) parts.push((parts.length && rest < 100 ? "and " : "") + below1000(rest));
  let words = rupees === 0 ? "Zero" : parts.join(" ");
  words = `Rupees ${words}`;
  if (paise) words += ` and ${below100(paise)} Paise`;
  return `${words} Only`;
}
