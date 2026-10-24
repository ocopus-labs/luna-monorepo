-- LOC-1: branch dimension and effective catalog (foundations plan §3.2, §3.8).
-- Hand-authored, additive, no row rewrite beyond the small backfill below.
--
-- 1. The subset of franchise-plan F2's columns on `businesses` that LOC-1
--    needs (same names and semantics, so F2's `franchise_hq_core` skips them):
--    - franchise_relation: 'company' (the brand owns the outlet) or
--      'franchisee' (a third party owns it); NULL when not in a franchise;
--    - hq_access: what HQ gets at the outlet, 'console' (read-only console,
--      the franchisee default) or 'manager' (MANAGER; company outlets);
--      NULL when not in a franchise;
--    - franchise_joined_at: when the outlet joined its current franchise (HQ
--      never sees outlet data from before it); NULL when not in a franchise.
--    Backfill (F2's): every current member is a company outlet with manager
--    access, joined at its row's updated_at.
-- 2. `catalogs.currency`: the currency a brand catalog's prices are in
--    (NULL on a local catalog: the outlet's own). A brand catalog is in an
--    outlet's read scope only when the outlet's currency is the brand's, so a
--    brand price is never charged in another currency. Existing brand
--    catalogs (none expected) take their members' most common currency, else
--    INR.
-- 3. CAT-3 follow-up: the CAT-1 FK catalog_combo_components → catalog_items
--    (component) becomes DEFERRABLE INITIALLY DEFERRED, so deleting a business
--    or catalog that has combos in one statement no longer fails (Postgres
--    checked the NO ACTION FK before the catalogs cascade reached the combo
--    rows). Checked at commit instead; nothing else changes.
--
-- The CHECK constraints are SQL-only (not in schema.prisma; `prisma migrate
-- diff` ignores them and the FK's deferrability, so db:check-drift is clean).
-- Reverse: rollback.sql in this folder (rehearsed on pos_test).

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "businesses"
  ADD COLUMN "franchise_relation" TEXT,
  ADD COLUMN "hq_access" TEXT,
  ADD COLUMN "franchise_joined_at" TIMESTAMP(3);

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_franchise_relation_check"
    CHECK ("franchise_relation" IS NULL OR "franchise_relation" IN ('company', 'franchisee')),
  ADD CONSTRAINT "businesses_hq_access_check"
    CHECK ("hq_access" IS NULL OR "hq_access" IN ('console', 'manager'));

UPDATE "businesses"
   SET "franchise_relation" = 'company',
       "hq_access" = 'manager',
       "franchise_joined_at" = "updated_at"
 WHERE "franchise_id" IS NOT NULL
   AND "franchise_relation" IS NULL;

ALTER TABLE "catalogs" ADD COLUMN "currency" TEXT;

UPDATE "catalogs" c
   SET "currency" = COALESCE(
         (SELECT b."currency" FROM "businesses" b
           WHERE b."franchise_id" = c."franchise_id"
           GROUP BY b."currency"
           ORDER BY count(*) DESC, b."currency"
           LIMIT 1),
         'INR')
 WHERE c."franchise_id" IS NOT NULL AND c."currency" IS NULL;

ALTER TABLE "catalogs"
  ADD CONSTRAINT "catalogs_brand_currency_check"
    CHECK ("franchise_id" IS NULL OR "currency" IS NOT NULL);

ALTER TABLE "catalog_combo_components"
  ALTER CONSTRAINT "catalog_combo_components_catalog_id_component_item_id_fkey"
  DEFERRABLE INITIALLY DEFERRED;

COMMIT;
