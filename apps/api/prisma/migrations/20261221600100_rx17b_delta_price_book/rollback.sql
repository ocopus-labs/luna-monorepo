-- RX-17b rollback. Run only with the RX-17b API stopped (an older API reads
-- `pricing` directly and cannot read a v3 delta row). Every delta is first
-- materialised into the full book it stands for (base entries replaced in
-- place, removed ids dropped, new items appended, as `materialisePriceBook`;
-- checked against it by test/catalog-price-book-delta.e2e-spec.ts), so no
-- price book is lost; then the column goes and the migration record with it
-- (or run `pnpm exec prisma7 migrate resolve --rolled-back
-- 20261221600100_rx17b_delta_price_book` instead of that DELETE).
BEGIN;
SET LOCAL lock_timeout = '15s';
UPDATE "menu_revisions" d
   SET "pricing" = (
         SELECT jsonb_build_object(
                  'v', CASE WHEN EXISTS (
                         SELECT 1 FROM jsonb_array_elements(m.items) e WHERE e ? 'variants'
                       ) THEN 2 ELSE 1 END,
                  'items', m.items,
                  'modifierGroups', b."pricing"->'modifierGroups',
                  'categories', b."pricing"->'categories')
           FROM "menu_revisions" b,
                LATERAL (
                  SELECT COALESCE(jsonb_agg(x.e ORDER BY x.o), '[]'::jsonb) AS items
                    FROM (
                      SELECT COALESCE(n.e, be.e) AS e, be.o
                        FROM jsonb_array_elements(b."pricing"->'items') WITH ORDINALITY AS be(e, o)
                        LEFT JOIN jsonb_array_elements(d."pricing"->'items') AS n(e)
                          ON n.e->>'id' = be.e->>'id'
                       WHERE n.e IS NOT NULL
                          OR NOT (d."pricing"->'removed' ? (be.e->>'id'))
                      UNION ALL
                      SELECT n.e, 2000000000 + n.o
                        FROM jsonb_array_elements(d."pricing"->'items') WITH ORDINALITY AS n(e, o)
                       WHERE NOT EXISTS (
                         SELECT 1 FROM jsonb_array_elements(b."pricing"->'items') AS be(e)
                          WHERE be.e->>'id' = n.e->>'id')
                    ) x
                ) m
          WHERE b."business_id" = d."business_id"
            AND b."revision" = d."base_revision"
            AND b."base_revision" IS NULL),
       "base_revision" = NULL
 WHERE d."base_revision" IS NOT NULL
   AND EXISTS (SELECT 1 FROM "menu_revisions" b
                WHERE b."business_id" = d."business_id"
                  AND b."revision" = d."base_revision"
                  AND b."base_revision" IS NULL);
-- A delta whose base is gone can't be materialised: it is dropped (readers
-- already treat it as not kept).
DELETE FROM "menu_revisions" WHERE "base_revision" IS NOT NULL;
ALTER TABLE "menu_revisions" DROP COLUMN "base_revision";
DELETE FROM "_prisma_migrations"
 WHERE "migration_name" = '20261221600100_rx17b_delta_price_book';
COMMIT;
