// Reading a GPI bill's lines into products and packs. Needs no database.
import assert from "node:assert/strict";
import { parseBill } from "../lib/bill-parse";

const LIST = ["FS Crush Tropical 10s", "FS Crush 10s", "FS Clove Crush 69mm 10s", "FS Clove Crush 64mm 10s"];
const MINT = "FS Crush Mint 10s";
const read = (line: string, list: string[]) => parseBill(line, list).lines[0];

// GPI prints a quantity under one M without its zero.
for (const qty of [".6 M", ".6", "0.6 M", "0.600 M"]) {
  const l = read(`18 CIG0002628/Four Square 24022040 ${qty} 10,311.89 6,187.13`, [...LIST, MINT]);
  assert.deepEqual([l.productName, l.milles, l.quantity, l.sticksPerPack, l.gpiCode], [MINT, 0.6, 60, 10, undefined], qty);
}
assert.equal(read("1 CIG0002638/Four Square 24022040 12.600 M 9,277.72", LIST).milles, 12.6);
assert.equal(read("1 CIG0002638/Four Square 24022040 3 M 9,277.72", LIST).milles, 3);

// Crush Mint is never taken for another Crush: until it is in the list it comes back as a new product.
const l = read("18 CIG0002628/Four Square 24022040 .6 M", LIST);
assert.deepEqual([l.productName, l.gpiCode, l.newName, l.hsn, l.milles, l.sticksPerPack], [null, "CIG0002628", MINT, "24022040", 0.6, 10]);
assert.equal(read("1 CIG0002638/Four Square 24022040 1 M", [...LIST, MINT]).productName, "FS Crush Tropical 10s");
assert.equal(read("1 CIG0002096/Four Square 24022040 1 M", [...LIST, MINT]).productName, "FS Clove Crush 69mm 10s");
console.log("bill reading: all checks passed");
