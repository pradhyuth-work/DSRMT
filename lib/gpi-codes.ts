import type { Prisma } from "@prisma/client";
import { HttpError } from "./api";
import { BILL_ALIASES } from "./bill-aliases";
import { round2 } from "./money";
import { reserveProductCode } from "./product-codes";
import { isPieceItem } from "./purchase";

/**
 * GPI brand codes (CIG0002051, ...) given to products added from a purchase bill, on top of the built-in list in
 * bill-aliases.ts. Kept in AppSetting as "gpi_code:<code>" -> product id, so no schema change is needed and
 * renaming the product keeps its code.
 */
const PREFIX = "gpi_code:";
const nameKey = (s: string) => s.trim().toLowerCase();

/** Every saved code with the product it stands for. Codes of deleted products are left out. */
export async function listGpiCodes(tx: Prisma.TransactionClient): Promise<{ code: string; productId: string; product: string; sticksPerPack: number | null }[]> {
  const rows = await tx.appSetting.findMany({ where: { key: { startsWith: PREFIX } } });
  const products = new Map(
    (await tx.product.findMany({ where: { id: { in: rows.map((r) => r.value) } }, select: { id: true, name: true, sticksPerPack: true } })).map((p) => [p.id, p]),
  );
  return rows.flatMap((r) => {
    const p = products.get(r.value);
    return p ? [{ code: r.key.slice(PREFIX.length), productId: p.id, product: p.name, sticksPerPack: p.sticksPerPack }] : [];
  });
}

export interface PurchasedProduct {
  name: string; unitPrice: number; mrp: number; hsnCode: string; gstRate: number; gpiCode?: string;
  /** Undefined for piece items. */
  sticksPerPack?: number;
}

/** Adds a product that arrived on a purchase bill, inside the bill's own save. Its stock starts at zero; the bill adds the packs. */
export async function createPurchasedProduct(tx: Prisma.TransactionClient, p: PurchasedProduct) {
  const same = await tx.product.findFirst({ where: { name: { equals: p.name, mode: "insensitive" } }, select: { name: true } });
  if (same) throw new HttpError(409, `${same.name} is already in the product list: pick it there instead`);
  if (p.gpiCode) {
    const saved = (await listGpiCodes(tx)).find((c) => c.code === p.gpiCode);
    const builtIn = BILL_ALIASES[p.gpiCode];
    const owner = saved?.product ?? (builtIn && (await tx.product.findFirst({ where: { name: { equals: builtIn.product, mode: "insensitive" } }, select: { name: true } }))?.name);
    if (owner && nameKey(owner) !== nameKey(p.name)) throw new HttpError(409, `GPI code ${p.gpiCode} already belongs to ${owner}: pick that product instead`);
  }
  const product = await tx.product.create({
    data: {
      productCode: await reserveProductCode(tx, undefined), name: p.name, unitPrice: round2(p.unitPrice), stockQty: 0,
      sticksPerPack: p.sticksPerPack, hsnCode: p.hsnCode, gstRate: p.gstRate, mrp: round2(p.mrp), uqc: isPieceItem(p.name) ? "PCS" : undefined,
    },
  });
  if (p.gpiCode) {
    const key = PREFIX + p.gpiCode;
    await tx.appSetting.upsert({ where: { key }, update: { value: product.id }, create: { key, value: product.id } });
  }
  return product;
}
