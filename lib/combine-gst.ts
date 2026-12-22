import { inflateRawSync } from "node:zlib";
import { toCsv } from "@/lib/api";
import { round2 } from "@/lib/money";

/**
 * Merges the GST packs of the other Varasidhi apps (same GSTIN) into this app's, so there is one set of files
 * to file. Every app writes its pack in the same layouts; a future GT app only has to do the same.
 */
export type PackFiles = Map<string, string>;
export interface Source { name: string; files: PackFiles }

/** The files of a ZIP (stored or deflated), read as text. */
export function unzipText(zip: Uint8Array): PackFiles {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Not a ZIP file");
  const files: PackFiles = new Map();
  let at = view.getUint32(end + 16, true);
  const text = new TextDecoder();
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = text.decode(zip.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = zip.subarray(start, start + size);
    if (!name.endsWith(".png")) files.set(name, text.decode(method === 8 ? inflateRawSync(data) : data));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (csv[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

const add = (a: string, b: string) => (a === "" && b === "" ? "" : String(round2(Number(a || 0) + Number(b || 0))));

/** Rows of the same file from every app. Columns are matched by heading; rows alike in `keys` are added up. */
function mergeCsv(texts: string[], keys?: string[]): string {
  const tables = texts.map(parseCsv);
  const header = tables[0][0];
  const rows = tables.flatMap(([own, ...body]) => {
    if (keys && own.join() !== header.join()) throw new Error(`The apps' GST files have different columns (${own.join(", ")})`);
    return body.map((r) => header.map((h) => r[own.indexOf(h)] ?? ""));
  });
  if (!keys) return toCsv(header, rows);
  const merged = new Map<string, string[]>();
  const keyAt = keys.map((k) => header.indexOf(k));
  for (const r of rows) {
    const key = keyAt.map((i) => r[i]).join("|");
    const have = merged.get(key);
    merged.set(key, have ? have.map((v, i) => (keyAt.includes(i) ? v : add(v, r[i]))) : r);
  }
  return toCsv(header, [...merged.values()]);
}

const n2 = (n: number) => (n === 0 ? "0.00" : String(round2(n)));

/** Target's sales register text: one set of headings, all invoices by date, totals worked again. */
function mergeRegister(texts: string[]): string {
  const split = texts.map((t) => t.split("\r\n"));
  const head = split[0].slice(0, 6);
  const day = (l: string) => l.slice(0, 10).split("-").reverse().join("-");
  const lines = split.flatMap((ls) => ls.slice(6).filter((l) => /^\d{2}-\d{2}-\d{4}\t/.test(l))).sort((a, b) => day(a).localeCompare(day(b)));
  const col = (i: number) => round2(lines.reduce((a, l) => a + Number(l.split("\t")[i] || 0), 0));
  const totals = ["", "", "Net Totals", "", ...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => n2(col(i))), String(col(14)), "", ...[16, 17, 18, 19, 20].map((i) => n2(col(i)))];
  return [...head, ...lines, "", totals.join("\t") + "\t"].join("\r\n") + "\r\n";
}

/** Supplier bills entered in more than one app: their input tax would be counted twice. */
function repeatedBills(sources: Source[]): string[] {
  const seen = new Map<string, string>();
  const repeated = new Set<string>();
  for (const s of sources) {
    const [header, ...rows] = parseCsv(s.files.get("purchase-register.csv") ?? "");
    if (!header) continue;
    const [no, gstin] = [header.indexOf("Supplier invoice no"), header.indexOf("Supplier GSTIN")];
    for (const r of rows) {
      const bill = `${r[no].trim().toUpperCase()} (${r[gstin].trim().toUpperCase()})`;
      const first = seen.get(bill);
      if (first && first !== s.name) repeated.add(`CHECK ITC: bill ${bill} is entered in both ${first} and ${s.name}. If it is the same entry twice, its GST is counted twice.`);
      else seen.set(bill, s.name);
    }
  }
  return [...repeated];
}

const HSN_KEYS = ["HSN", "Description", "UQC", "Rate"];
const MERGE_KEYS: Record<string, string[] | undefined> = {
  "b2b.csv": undefined, "cdnr.csv": undefined, "docs.csv": undefined, "purchase-register.csv": undefined,
  "b2cs.csv": ["Type", "Place Of Supply", "Rate", "E-Commerce GSTIN"],
  "hsn(B2B).csv": HSN_KEYS, "hsn(B2C).csv": HSN_KEYS,
  "gstr3b-itc.csv": ["Part", "Details"],
};

/** The combined files. The first source is this app; its file layouts lead. */
export function combinePacks(sources: Source[]): { files: PackFiles; notes: string[] } {
  const files: PackFiles = new Map();
  for (const [name, keys] of Object.entries(MERGE_KEYS)) {
    const texts = sources.map((s) => {
      const t = s.files.get(name);
      if (t === undefined) throw new Error(`${s.name}'s GST pack has no ${name}`);
      return t;
    });
    // A pack's "MRP" column is this app's "MRP per pack / pc".
    files.set(name, mergeCsv(name === "purchase-register.csv" ? texts.map((t) => t.replace(/,MRP,/, ",MRP per pack / pc,")) : texts, keys));
  }
  const registers = sources.map((s) => [...s.files].find(([n]) => /^SL\d+\.TXT$/.test(n)));
  if (registers.some((r) => !r)) throw new Error("A GST pack has no sales register");
  files.set(registers[0]![0], mergeRegister(registers.map((r) => r![1])));
  const notes = sources.slice(1).flatMap((s) => (s.files.get("notes.txt") ?? "").split("\r\n").filter(Boolean).map((n) => `${s.name}: ${n}`));
  return { files, notes: [...repeatedBills(sources), ...notes] };
}
