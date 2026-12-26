"use client";

import { GPI_CODE, isPieceItem } from "@/lib/purchase";
import type { NewPurchaseProduct } from "@/lib/types";

/** Sentinel <select> value meaning "a product that isn't in the list yet". */
export const NEW_PRODUCT = "__new__";
export interface NewProductForm { name: string; gpiCode: string; unitPrice: string }
export const blankProduct: NewProductForm = { name: "", gpiCode: "", unitPrice: "" };

const codeOk = (f: NewProductForm) => !f.gpiCode.trim() || GPI_CODE.test(f.gpiCode.trim());
/** The line's own MRP and HSN are part of the new product too, so they are checked with it. */
export const newProductReady = (f: NewProductForm, mrp: string, hsn: string) =>
  !!f.name.trim() && Number(f.unitPrice) > 0 && codeOk(f) && Number(mrp) > 0 && /^\d{4,8}$/.test(hsn.trim());
export const newProductPayload = (f: NewProductForm, mrp: string, hsn: string): NewPurchaseProduct => ({
  name: f.name.trim(), unitPrice: Number(f.unitPrice), mrp: Number(mrp), hsnCode: hsn.trim(), gpiCode: f.gpiCode.trim() || undefined,
});

/** What a new product needs beyond the line's own HSN, GST, MRP and pack size. It is added when the bill is saved. */
export function NewProductFields({ value, onChange }: { value: NewProductForm; onChange: (v: NewProductForm) => void }) {
  return (
    <div className="space-y-2">
      <label className="block min-w-0">
        <span className="label">New product name</span>
        <input className="input py-1" maxLength={120} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder="As it should show in the app" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0">
          <span className="label">GPI code</span>
          <input className="input py-1 uppercase" maxLength={10} value={value.gpiCode} onChange={(e) => onChange({ ...value, gpiCode: e.target.value.toUpperCase() })} placeholder="CIG0002051" />
        </label>
        <label className="min-w-0">
          <span className="label">Selling price</span>
          <input className="input py-1" inputMode="decimal" value={value.unitPrice} onChange={(e) => onChange({ ...value, unitPrice: e.target.value })} />
        </label>
      </div>
      {!codeOk(value) && <p className="text-xs text-danger-foreground">The GPI code is CIG and 7 digits, as on the bill.</p>}
      {!value.gpiCode.trim() && !isPieceItem(value.name) && <p className="text-xs text-muted-foreground">With the GPI code saved, the next uploaded bill finds this product by itself.</p>}
    </div>
  );
}
