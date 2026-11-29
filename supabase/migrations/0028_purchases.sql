-- 0028_purchases.sql
-- Supplier bills entered under Billing -> Inwarding, with prices per M, for the purchase GST reports.
-- Run after 0027 and BEFORE deploying this code. Safe to re-run. Nothing existing is changed.
-- Earlier inwards have no price, so they do not appear in the purchase reports.

BEGIN;

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "sticksPerPack" INTEGER;

CREATE TABLE IF NOT EXISTS "Purchase" (
  "id" TEXT NOT NULL,
  "supplierName" TEXT NOT NULL,
  "supplierGstin" TEXT NOT NULL,
  "invoiceNo" TEXT NOT NULL,
  "invoiceDate" TIMESTAMP(3) NOT NULL,
  "financialYear" TEXT NOT NULL,
  "priceMode" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Purchase_priceMode_check" CHECK ("priceMode" IN ('MRP', 'INCLUSIVE', 'EXCLUSIVE'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "Purchase_supplierGstin_invoiceNo_financialYear_key"
  ON "Purchase"("supplierGstin", "invoiceNo", "financialYear");
CREATE INDEX IF NOT EXISTS "Purchase_invoiceDate_idx" ON "Purchase"("invoiceDate");

CREATE TABLE IF NOT EXISTS "PurchaseLine" (
  "id" TEXT NOT NULL,
  "purchaseId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "hsnCode" TEXT NOT NULL,
  "gstRate" DOUBLE PRECISION NOT NULL,
  "quantity" DOUBLE PRECISION NOT NULL,
  "quantityUnit" TEXT NOT NULL,
  "sticksPerPack" INTEGER NOT NULL,
  "packs" INTEGER NOT NULL,
  "pricePerM" DOUBLE PRECISION NOT NULL,
  "mrp" DOUBLE PRECISION,
  "taxable" DOUBLE PRECISION NOT NULL,
  "taxAmt" DOUBLE PRECISION NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "PurchaseLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PurchaseLine_quantityUnit_check" CHECK ("quantityUnit" IN ('M', 'PACK')),
  CONSTRAINT "PurchaseLine_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PurchaseLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "PurchaseLine_purchaseId_idx" ON "PurchaseLine"("purchaseId");
CREATE INDEX IF NOT EXISTS "PurchaseLine_productId_idx" ON "PurchaseLine"("productId");

-- Same lock-down as every other table: only the app's server connection reads it.
ALTER TABLE "Purchase" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PurchaseLine" ENABLE ROW LEVEL SECURITY;

COMMIT;
