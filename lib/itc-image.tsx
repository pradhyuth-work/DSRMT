import { ImageResponse } from "next/og";

/** Colours of the Target screen this picture copies: black, cyan rules, red header bar, green figures. */
const C = { bg: "#000", rule: "#12b5b5", red: "#b00000", green: "#3ce03c", cyan: "#12b5b5", white: "#f2f2f2", yellow: "#e8e83c" };
const W = 1396;
const COLS = [70, 478, 200, 200, 200, 200];

const ROWS: { code: string; label: string; v?: "a5" | "c1" }[] = [
  { code: "A1", label: "Import of Goods" }, { code: "A2", label: "Import of Services" }, { code: "A3", label: "Inward Supplies (RC)" },
  { code: "A4", label: "Inward Supplies (ISD)" }, { code: "A5", label: "All other ITC", v: "a5" }, { code: "B1", label: "As per rules 42 & 43" },
  { code: "B2", label: "Others" }, { code: "C1", label: "Net ITC Available (A-B)", v: "c1" }, { code: "D1", label: "As per Section 17(5)" },
];

const f = (n: number) => n.toFixed(2);
const dmy = (y: number, m: number, d: number) => `${String(d).padStart(2, "0")}-${String(m).padStart(2, "0")}-${y}`;

/** A picture of GSTR-3B 4.0 Eligible ITC for the month (the figures Target's screen shows), as a PNG. */
export async function itcPng(month: string, itc: { igst: number; cgst: number; sgst: number }, sellerName: string, origin: string): Promise<Uint8Array> {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = new Date().toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
  const font = async (file: string) => (await fetch(`${origin}/fonts/${file}`)).arrayBuffer();
  const [regular, bold] = await Promise.all([font("LiberationSans-Regular.ttf"), font("LiberationSans-Bold.ttf")]);

  const cell = (i: number, text: string, color: string, align: "left" | "right" = "left", weight = 400) => (
    <div key={i} style={{ display: "flex", width: COLS[i], padding: "0 14px", justifyContent: align === "right" ? "flex-end" : "flex-start", color, fontWeight: weight, fontSize: 26 }}>{text}</div>
  );
  const height = 150 + 60 + 40 + ROWS.length * 42 + 50;

  const image = new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", width: W, height, background: C.bg, color: C.white, border: `4px solid ${C.yellow}`, padding: "10px 24px", fontSize: 26 }}>
        <div style={{ display: "flex", justifyContent: "space-between", color: C.green, fontSize: 30 }}>
          <div style={{ display: "flex" }}>{sellerName.toUpperCase()}</div>
          <div style={{ display: "flex", background: C.red, color: C.white, padding: "0 20px" }}>Form GSTR-3B</div>
          <div style={{ display: "flex" }}>{today}</div>
        </div>
        <div style={{ display: "flex", borderTop: `2px solid ${C.rule}`, marginTop: 8, paddingTop: 8, color: C.cyan, fontSize: 28 }}>
          From: <span style={{ color: C.green, margin: "0 18px 0 8px" }}>{dmy(y, m, 1)}</span> To: <span style={{ color: C.green, marginLeft: 8 }}>{dmy(y, m, last)}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", borderTop: `2px solid ${C.rule}`, marginTop: 8, paddingTop: 8, color: C.green, fontSize: 28 }}>
          <div style={{ display: "flex" }}>4.0) Eligible ITC</div>
          <div style={{ display: "flex" }}>(A) ITC Available (whether in full or part)</div>
        </div>
        <div style={{ display: "flex", background: C.red, marginTop: 12, height: 40, alignItems: "center", fontSize: 26 }}>
          {["", "Details", "IGST", "CGST", "SGST/UT Tax", "CESS"].map((h, i) => cell(i, h, C.white, i > 1 ? "right" : "left"))}
        </div>
        {ROWS.map((r) => {
          const v = r.v ? [itc.igst, itc.cgst, itc.sgst] : null;
          return (
            <div key={r.code} style={{ display: "flex", height: 42, alignItems: "center" }}>
              {cell(0, r.code, C.green)}
              {cell(1, r.label, C.green)}
              {cell(2, v && v[0] ? f(v[0]) : "", C.green, "right")}
              {cell(3, v && v[1] ? f(v[1]) : "", C.green, "right")}
              {cell(4, v && v[2] ? f(v[2]) : "", C.green, "right")}
              {cell(5, "", C.green, "right")}
            </div>
          );
        })}
        <div style={{ display: "flex", borderTop: `2px solid ${C.rule}`, marginTop: 8 }} />
      </div>
    ),
    { width: W, height, fonts: [{ name: "Liberation Sans", data: regular, weight: 400, style: "normal" }, { name: "Liberation Sans", data: bold, weight: 700, style: "normal" }] },
  );
  return new Uint8Array(await image.arrayBuffer());
}
