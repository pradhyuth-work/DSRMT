-- 0029_purchase_price_unit.sql
-- Inwarding: the price can be per M or per pack, and Imli / Lemon are entered in pieces.
-- Run after 0028 and BEFORE deploying this code. Safe to re-run. Existing lines stay "per M".

BEGIN;

ALTER TABLE "PurchaseLine" ADD COLUMN IF NOT EXISTS "priceUnit" TEXT NOT NULL DEFAULT 'M';

ALTER TABLE "PurchaseLine" DROP CONSTRAINT IF EXISTS "PurchaseLine_quantityUnit_check";
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_quantityUnit_check" CHECK ("quantityUnit" IN ('M', 'PACK', 'PCS'));
ALTER TABLE "PurchaseLine" DROP CONSTRAINT IF EXISTS "PurchaseLine_priceUnit_check";
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_priceUnit_check" CHECK ("priceUnit" IN ('M', 'PACK', 'PCS'));

COMMIT;
