-- CAT-8b: catalog_item_aliases ("adopt into brand"; foundations plan §3.3,
-- §3.8 "CAT-8"). Hand-authored, additive: one new, empty table.
--
-- An outlet adopts one of its own (local) items X into a brand item Y: the
-- adopt transaction archives X in the outlet's own catalog, re-points the
-- outlet's recipes, stock states and staff favorites to Y, and writes one row
-- here, (business_id, alias_id = X) → (catalog_id, item_id = Y). History is
-- never rewritten (orders, sales_daily_items and reviews keep X); reports
-- group X under Y through this row.
--
-- - Key (business_id, alias_id): an old id is adopted at most once per
--   outlet (ids are unique only per catalog, hence the business in the key).
-- - (catalog_id, item_id) → catalog_items: the target must exist (catalog
--   rows are archived, never deleted, so the alias outlives an archived Y).
-- - Tenant model (carries business_id; added to TENANT_MODELS).
--
-- Reverse: rollback.sql in this folder (rehearsed on pos_test).

BEGIN;

SET LOCAL lock_timeout = '15s';

CREATE TABLE "catalog_item_aliases" (
    "business_id" TEXT NOT NULL,
    "alias_id" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "catalog_item_aliases_pkey" PRIMARY KEY ("business_id","alias_id")
);

CREATE INDEX "catalog_item_aliases_catalog_id_item_id_idx" ON "catalog_item_aliases"("catalog_id", "item_id");

ALTER TABLE "catalog_item_aliases" ADD CONSTRAINT "catalog_item_aliases_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_aliases" ADD CONSTRAINT "catalog_item_aliases_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
