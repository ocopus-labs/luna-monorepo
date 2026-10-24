-- LOC-1 rollback: the exact reverse of migration.sql in this folder.
-- Drops catalogs.currency and the three F2 columns (if F2 has merged since, do NOT run this: F2
-- owns them then) and makes the combo component FK immediate again. Deletes
-- this migration's _prisma_migrations row so `migrate deploy` would apply it
-- again. Restart the API (or RECONNECT PgBouncer) afterwards: `businesses`
-- loses columns. Rehearsed on pos_test.

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "catalog_combo_components"
  ALTER CONSTRAINT "catalog_combo_components_catalog_id_component_item_id_fkey"
  NOT DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE "catalogs"
  DROP CONSTRAINT IF EXISTS "catalogs_brand_currency_check",
  DROP COLUMN IF EXISTS "currency";

ALTER TABLE "businesses"
  DROP CONSTRAINT IF EXISTS "businesses_hq_access_check",
  DROP CONSTRAINT IF EXISTS "businesses_franchise_relation_check",
  DROP COLUMN IF EXISTS "franchise_joined_at",
  DROP COLUMN IF EXISTS "hq_access",
  DROP COLUMN IF EXISTS "franchise_relation";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261214100000_loc1_branch_dimension';

COMMIT;
