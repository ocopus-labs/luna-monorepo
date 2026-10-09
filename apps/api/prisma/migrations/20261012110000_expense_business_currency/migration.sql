-- Finance phase B (finance-brief BE-FIN-32): an expense is in its business's
-- currency. Until now `create` wrote the literal 'INR' when the client sent no
-- currency, so a business on another currency has INR-labelled rows that the
-- summary (which counts only the business currency) would leave out. Those
-- rows were never really INR: relabel them. Rows a client explicitly sent in
-- another currency than INR are left alone.
UPDATE "expenses" AS e
SET "currency" = r."currency"
FROM "restaurants" AS r
WHERE r."id" = e."restaurant_id"
  AND e."currency" = 'INR'
  AND r."currency" IS NOT NULL
  AND r."currency" <> 'INR';
