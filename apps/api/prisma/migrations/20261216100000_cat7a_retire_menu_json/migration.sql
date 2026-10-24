-- CAT-7a (foundations plan §3.8): stop writing the JSON compat copy; retire
-- the column. Hand-authored, reversible (rollback.sql in this folder,
-- rehearsed on pos_test).
--
-- Since CAT-3 every catalog write goes to the relational rows and, until
-- now, also regenerated `menu_items.categories` (the MenuData blob) from
-- them; since CAT-6 nothing reads it but the CATALOG_READS=json kill switch,
-- the stale-rows fallback and the backfill/parity tools, all removed in the
-- same PR. This migration:
--
-- 1. refuses unless every business has at most one head row (CAT-2 found 0
--    extra heads on pos and pos_test; the oldest was always the one read);
-- 2. refuses unless every head is current (catalog_id names a catalog the
--    business owns and rows_revision = revision) or is empty on both sides
--    (empty JSON and no live item in an own catalog). A stale head was read
--    from its JSON until now; after CAT-7a it reads its rows, so a stale head
--    with a non-empty JSON (data the rows may not hold) or with live own
--    items (refused before, orderable after) must be looked at first. None on
--    pos_test at authoring;
-- 3. renames `categories` → `categories_retired` and drops its NOT NULL
--    (nothing writes it any more; new heads leave it NULL). CAT-7b drops it
--    after >= 2 weeks of soak, with the user's OK;
-- 4. replaces the plain index on business_id with UNIQUE(business_id)
--    (Prisma model `CatalogHead`, `@@map("menu_items")`, `businessId
--    @unique` → index name `menu_items_business_id_key`).
--
-- Not CONCURRENTLY (the plan's prod note): `menu_items` holds one row per
-- business, so the build takes milliseconds, and the RENAME COLUMN takes an
-- ACCESS EXCLUSIVE lock for the same moment anyway. Restart the API (or
-- RECONNECT PgBouncer) afterwards: prepared statements naming `categories`
-- must not survive, and the new build must be the one running.

BEGIN;

SET LOCAL lock_timeout = '15s';

-- Serialise against catalog writers for the checks and the DDL.
LOCK TABLE "menu_items" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  dup integer;
  stale integer;
BEGIN
  SELECT count(*) INTO dup FROM (
    SELECT business_id FROM "menu_items" GROUP BY business_id HAVING count(*) > 1
  ) d;
  IF dup > 0 THEN
    RAISE EXCEPTION 'CAT-7a refused: % business(es) have more than one menu_items head row; de-duplicate first (keep the oldest by created_at, id)', dup;
  END IF;

  SELECT count(*) INTO stale
    FROM "menu_items" h
   WHERE NOT (EXISTS (SELECT 1 FROM "catalogs" c
                       WHERE c.id = h.catalog_id AND c.business_id = h.business_id)
              AND h.rows_revision IS NOT DISTINCT FROM h.revision)
     AND (NOT COALESCE(
            (SELECT bool_and(CASE WHEN jsonb_typeof(h.categories -> k) = 'array'
                                  THEN jsonb_array_length(h.categories -> k) = 0
                                  ELSE h.categories -> k IS NULL END)
               FROM unnest(ARRAY['categories', 'items', 'modifierGroups', 'groups']) k)
            AND (h.categories -> 'posLayout') IS NULL,
            false)
          OR EXISTS (SELECT 1 FROM "catalog_items" i
                       JOIN "catalogs" c ON c.id = i.catalog_id
                      WHERE c.business_id = h.business_id AND i.archived_at IS NULL));
  IF stale > 0 THEN
    RAISE EXCEPTION 'CAT-7a refused: % head(s) are stale (rows_revision behind, or catalog_id not the business''s own) with a non-empty menu JSON or live own items; run the CAT-8b build''s catalog:parity / a catalog write for them first', stale;
  END IF;
END $$;

ALTER TABLE "menu_items" RENAME COLUMN "categories" TO "categories_retired";

ALTER TABLE "menu_items" ALTER COLUMN "categories_retired" DROP NOT NULL;

DROP INDEX IF EXISTS "menu_items_business_id_idx";

CREATE UNIQUE INDEX "menu_items_business_id_key" ON "menu_items"("business_id");

COMMIT;
