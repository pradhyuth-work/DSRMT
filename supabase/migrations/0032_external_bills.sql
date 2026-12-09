-- 0032_external_bills.sql
-- B2C bills made outside the app (another billing series, uploaded as CSV) so they appear in the GSTR
-- reports. Separate from "Invoice": they never touch stock, balances, payments or e-invoicing.
-- Run BEFORE deploying this code. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS "ExternalBill" (
  "id" TEXT NOT NULL,
  "invoiceNumber" TEXT NOT NULL,
  "series" TEXT NOT NULL,
  "billDate" TIMESTAMP(3) NOT NULL,
  "buyer" TEXT NOT NULL,
  "totalAmount" DOUBLE PRECISION NOT NULL,
  "batchId" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExternalBill_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ExternalBill_invoiceNumber_key" ON "ExternalBill"("invoiceNumber");
CREATE INDEX IF NOT EXISTS "ExternalBill_billDate_idx" ON "ExternalBill"("billDate");
CREATE INDEX IF NOT EXISTS "ExternalBill_batchId_idx" ON "ExternalBill"("batchId");

CREATE TABLE IF NOT EXISTS "ExternalBillItem" (
  "id" TEXT NOT NULL,
  "billId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" DOUBLE PRECISION NOT NULL,
  "rate" DOUBLE PRECISION NOT NULL,
  "taxMode" TEXT NOT NULL,
  "mrp" DOUBLE PRECISION,
  "hsnCode" TEXT,
  "gstRate" DOUBLE PRECISION NOT NULL,
  "gross" DOUBLE PRECISION NOT NULL,
  "taxable" DOUBLE PRECISION NOT NULL,
  "taxAmt" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "ExternalBillItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExternalBillItem_billId_fkey" FOREIGN KEY ("billId") REFERENCES "ExternalBill"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ExternalBillItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ExternalBillItem_billId_idx" ON "ExternalBillItem"("billId");
CREATE INDEX IF NOT EXISTS "ExternalBillItem_productId_idx" ON "ExternalBillItem"("productId");

ALTER TABLE "ExternalBill" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalBillItem" ENABLE ROW LEVEL SECURITY;

COMMIT;
