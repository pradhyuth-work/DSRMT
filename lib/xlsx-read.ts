// Minimal .xlsx reader for the browser (and Node 18+): returns the first sheet as rows of text.
// An .xlsx is a ZIP of XML parts; entries are stored or deflated, read here with DecompressionStream.
// Numbers come back as their plain text (a date is its Excel serial number, e.g. "46361").

const u16 = (d: DataView, o: number) => d.getUint16(o, true);
const u32 = (d: DataView, o: number) => d.getUint32(o, true);

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Every file of the ZIP by name, decompressed. */
async function unzip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buf);
  const d = new DataView(buf);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) if (u32(d, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("This is not an Excel (.xlsx) file");
  const count = u16(d, eocd + 10);
  let p = u32(d, eocd + 16);
  const files = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(d, p) !== 0x02014b50) throw new Error("The Excel file looks damaged");
    const method = u16(d, p + 10), csize = u32(d, p + 20);
    const nameLen = u16(d, p + 28), extraLen = u16(d, p + 30), commentLen = u16(d, p + 32), local = u32(d, p + 42);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(name)) continue;
    const start = local + 30 + u16(d, local + 26) + u16(d, local + 28);
    const raw = bytes.subarray(start, start + csize);
    files.set(name, method === 0 ? raw : method === 8 ? await inflateRaw(raw) : (() => { throw new Error("Unsupported Excel file"); })());
  }
  return files;
}

const unesc = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unesc(m[1])).join("");
const colNo = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export async function readXlsxRows(buf: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buf);
  const dec = new TextDecoder();
  const sheetName = [...files.keys()].filter((k) => k.startsWith("xl/worksheets/")).sort((a, b) => parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, "")))[0];
  if (!sheetName) throw new Error("No sheet found in that Excel file");
  const shared = files.has("xl/sharedStrings.xml")
    ? [...dec.decode(files.get("xl/sharedStrings.xml")!).matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];
  const xml = dec.decode(files.get(sheetName)!);
  const rows: string[][] = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(cm[1]);
      if (!ref || cm[2] === undefined) continue;
      const type = /\bt="(\w+)"/.exec(cm[1])?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(cm[2])?.[1];
      const val = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? textOf(cm[2]) : type === "b" ? (v === "1" ? "TRUE" : "FALSE") : v !== undefined ? unesc(v) : "";
      row[colNo(ref[1])] = val;
    }
    rows.push(Array.from(row, (x) => x ?? ""));
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Excel serial day number -> "dd-mm-yyyy". */
export function serialToDmy(serial: number): string {
  const d = new Date(Math.round((serial - 25_569) * 86_400_000));
  return `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
}
