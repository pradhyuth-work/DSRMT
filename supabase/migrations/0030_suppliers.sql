-- 0030_suppliers.sql
-- A supplier master, built up automatically from inwarded bills (POST /api/products/bulk-receive
-- upserts one by gstin on every submit) so the inwarding form can offer a picker instead of
-- free-typing the name and GSTIN every time. Purchase keeps its own supplierName/supplierGstin
-- snapshot regardless — editing a supplier here later never rewrites past bills.
-- Run after 0029 and BEFORE deploying this code. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS "Supplier" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "gstin" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Supplier_gstin_key" ON "Supplier"("gstin");

-- Back-fill from every distinct supplier already seen on past purchase bills.
INSERT INTO "Supplier" ("id", "name", "gstin", "createdAt")
SELECT DISTINCT ON ("supplierGstin") gen_random_uuid()::text, "supplierName", "supplierGstin", CURRENT_TIMESTAMP
FROM "Purchase"
ORDER BY "supplierGstin", "createdAt" DESC
ON CONFLICT ("gstin") DO NOTHING;

-- Same lock-down as every other table: only the app's server connection reads it.
ALTER TABLE "Supplier" ENABLE ROW LEVEL SECURITY;

COMMIT;
