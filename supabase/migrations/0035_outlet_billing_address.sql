-- 0035_outlet_billing_address.sql
-- An outlet's GST-registered (billing) address, for outlets registered in one state and delivered in another.
-- Only new nullable columns. Safe to re-run.

ALTER TABLE "Outlet" ADD COLUMN IF NOT EXISTS "billingAddress" TEXT;
ALTER TABLE "Outlet" ADD COLUMN IF NOT EXISTS "billingCity" TEXT;
ALTER TABLE "Outlet" ADD COLUMN IF NOT EXISTS "billingPincode" TEXT;
