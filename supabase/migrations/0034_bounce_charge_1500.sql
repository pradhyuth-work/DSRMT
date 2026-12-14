-- Cheque bounce charge is now Rs 1,500. New bounces get it from the app; this tops up cheques that
-- were already bounced at the old charge: one extra +adjustment on the outlet for the difference,
-- and the cheque's history shows 1500. Old entries are not rewritten. Safe to run again: a bounce
-- already at 1500 is skipped.
BEGIN;

DO $$
DECLARE
  e RECORD;
  bal double precision;
  diff double precision;
BEGIN
  FOR e IN SELECT * FROM "ChequeEvent" WHERE "action" = 'BOUNCED' AND "fee" > 0 AND "fee" < 1500 ORDER BY "createdAt", "id" FOR UPDATE LOOP
    diff := 1500 - e."fee";
    PERFORM 1 FROM "Outlet" WHERE "id" = e."outletId" FOR UPDATE;
    bal := round((
      COALESCE((SELECT sum("balanceDue") FROM "Invoice" WHERE "outletId" = e."outletId" AND "fulfilmentStatus" <> 'CANCELLED'), 0)
      + COALESCE((SELECT sum("delta") FROM "BalanceAdjustment" WHERE "outletId" = e."outletId"), 0))::numeric, 2);
    INSERT INTO "BalanceAdjustment" ("id", "outletId", "oldBalance", "newBalance", "delta", "mode", "reason", "createdById")
    VALUES (gen_random_uuid()::text, e."outletId", bal, bal + diff, diff, 'adjust',
      'Cheque bounce charge raised to 1500: cheque ' || COALESCE(
        (SELECT '#' || "chequeNumber" FROM "PaymentCollection" WHERE "chequeGroupId" = e."chequeGroupId" AND "chequeNumber" IS NOT NULL LIMIT 1), '(no number)'),
      e."staffId");
    UPDATE "ChequeEvent" SET "fee" = 1500 WHERE "id" = e."id";
  END LOOP;
END $$;

COMMIT;
