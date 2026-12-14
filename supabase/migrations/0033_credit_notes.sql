-- 0033_credit_notes.sql
-- Sales returns: a credit note against a bill made in the app (series MTC, starting at MTC-3).
-- Only new tables; nothing existing is changed. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS "CreditNote" (
  "id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "outletId" TEXT NOT NULL,
  "noteDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reason" TEXT NOT NULL,
  "restocked" BOOLEAN NOT NULL,
  "totalAmount" DOUBLE PRECISION NOT NULL,
  "appliedAmount" DOUBLE PRECISION NOT NULL,
  "creditBalance" DOUBLE PRECISION NOT NULL,
  "placeOfSupply" TEXT NOT NULL,
  "buyerGstin" TEXT,
  "createdById" TEXT NOT NULL,
  "createdByName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "irnStatus" TEXT NOT NULL DEFAULT 'NOT_REQUESTED',
  "irnTest" BOOLEAN NOT NULL DEFAULT false,
  "irn" TEXT,
  "ackNo" TEXT,
  "ackDate" TEXT,
  "qrImage" TEXT,
  "irnError" TEXT,
  "irnSentAt" TIMESTAMP(3),
  CONSTRAINT "CreditNote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreditNote_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CreditNote_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "CreditNote_number_key" ON "CreditNote"("number");
CREATE UNIQUE INDEX IF NOT EXISTS "CreditNote_seq_key" ON "CreditNote"("seq");
CREATE INDEX IF NOT EXISTS "CreditNote_invoiceId_idx" ON "CreditNote"("invoiceId");
CREATE INDEX IF NOT EXISTS "CreditNote_outletId_idx" ON "CreditNote"("outletId");
CREATE INDEX IF NOT EXISTS "CreditNote_noteDate_idx" ON "CreditNote"("noteDate");

CREATE TABLE IF NOT EXISTS "CreditNoteItem" (
  "id" TEXT NOT NULL,
  "creditNoteId" TEXT NOT NULL,
  "invoiceItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unitPrice" DOUBLE PRECISION NOT NULL,
  "subtotal" DOUBLE PRECISION NOT NULL,
  "mrp" DOUBLE PRECISION,
  "hsnCode" TEXT,
  "gstRate" DOUBLE PRECISION NOT NULL,
  "taxable" DOUBLE PRECISION NOT NULL,
  "taxAmt" DOUBLE PRECISION NOT NULL,
  CONSTRAINT "CreditNoteItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreditNoteItem_creditNoteId_fkey" FOREIGN KEY ("creditNoteId") REFERENCES "CreditNote"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CreditNoteItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "CreditNoteItem_creditNoteId_idx" ON "CreditNoteItem"("creditNoteId");
CREATE INDEX IF NOT EXISTS "CreditNoteItem_productId_idx" ON "CreditNoteItem"("productId");

ALTER TABLE "CreditNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CreditNoteItem" ENABLE ROW LEVEL SECURITY;

COMMIT;
