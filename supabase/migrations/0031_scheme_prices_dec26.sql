-- 0031_scheme_prices_dec26.sql
-- Trade offer for DEC-26: scheme price (= effective PTR) for the Marlboro lines. Run after 0030.
-- Only Product.schemePrice is touched; unit prices, switches and past bills are left as they are.
-- Safe to re-run.

BEGIN;

UPDATE "Product" SET "schemePrice" = v.price
FROM (VALUES
  ('Advance 20s', 436.0),
  ('Red 20s', 424.0),
  ('Blue Advance 20s', 330.0),
  ('Red Advance 20s', 330.0),
  ('Advance 10s', 218.0),
  ('Red 10s', 212.0),
  ('Compact 10s', 109.4)
) AS v(name, price)
WHERE "Product"."name" = v.name;

COMMIT;
