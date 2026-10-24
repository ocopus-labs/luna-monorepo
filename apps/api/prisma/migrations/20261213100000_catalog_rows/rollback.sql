-- CAT-1 rollback: the exact reverse of migration.sql in this folder. The
-- tables are unused until CAT-2/CAT-3, so nothing is lost before then. After
-- CAT-2 has backfilled rows, rolling back drops them (they are rebuilt from
-- menu_items.categories, which stays the source of truth until CAT-7a).
--
-- Restart the API (or RECONNECT PgBouncer) afterwards: menu_items loses two
-- columns. It also deletes this migration's _prisma_migrations row so
-- `migrate deploy` would apply it again. Rehearsed on pos_test.

BEGIN;

SET LOCAL lock_timeout = '15s';

-- Children first (FK order), then catalogs.
DROP TABLE IF EXISTS "catalog_backfill_leftovers";
DROP TABLE IF EXISTS "catalog_codes";
DROP TABLE IF EXISTS "catalog_outlet_overrides";
DROP TABLE IF EXISTS "catalog_pos_tabs";
DROP TABLE IF EXISTS "catalog_group_items";
DROP TABLE IF EXISTS "catalog_groups";
DROP TABLE IF EXISTS "catalog_item_option_groups";
DROP TABLE IF EXISTS "catalog_options";
DROP TABLE IF EXISTS "catalog_option_groups";
DROP TABLE IF EXISTS "catalog_combo_components";
DROP TABLE IF EXISTS "catalog_item_service_resources";
DROP TABLE IF EXISTS "catalog_item_service_staff";
DROP TABLE IF EXISTS "catalog_item_service";
DROP TABLE IF EXISTS "catalog_item_food";
DROP TABLE IF EXISTS "catalog_items";
DROP TABLE IF EXISTS "catalog_categories";

ALTER TABLE "menu_items" DROP CONSTRAINT IF EXISTS "menu_items_catalog_id_fkey";
DROP INDEX IF EXISTS "menu_items_catalog_id_idx";
ALTER TABLE "menu_items" DROP COLUMN IF EXISTS "catalog_id",
DROP COLUMN IF EXISTS "rows_revision";

DROP TABLE IF EXISTS "catalogs";

DROP INDEX IF EXISTS "business_users_id_business_id_key";
DROP INDEX IF EXISTS "resources_id_business_id_key";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261213100000_catalog_rows';

COMMIT;
