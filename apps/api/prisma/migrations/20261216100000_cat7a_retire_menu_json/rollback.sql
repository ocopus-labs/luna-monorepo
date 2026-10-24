-- CAT-7a rollback: the reverse of migration.sql in this folder. Rehearsed on
-- pos_test (apply → rollback → catalog:reproject --apply → re-apply).
--
-- Full rollback procedure (docs/catalog/README.md, "Rollback"):
--   1. stop the API;
--   2. run this file (prisma7 db execute --file …/rollback.sql);
--   3. rebuild the JSON from the rows, which are the truth and moved on
--      while nothing wrote the JSON:
--        pnpm --filter api catalog:reproject --db <name> --apply
--   4. deploy the previous build (CAT-8b, 72d7b4cf or later pre-CAT-7a) and
--      start it (or RECONNECT PgBouncer first).
--
-- Heads created after CAT-7a have no JSON (NULL): they get an empty menu
-- here so NOT NULL can come back; step 3 overwrites every head anyway.
-- Deletes this migration's _prisma_migrations row so `migrate deploy` would
-- apply it again.

BEGIN;

SET LOCAL lock_timeout = '15s';

LOCK TABLE "menu_items" IN ACCESS EXCLUSIVE MODE;

DROP INDEX IF EXISTS "menu_items_business_id_key";

CREATE INDEX IF NOT EXISTS "menu_items_business_id_idx" ON "menu_items"("business_id");

UPDATE "menu_items"
   SET "categories_retired" = '{"categories":[],"items":[],"modifierGroups":[],"groups":[]}'::jsonb
 WHERE "categories_retired" IS NULL;

ALTER TABLE "menu_items" ALTER COLUMN "categories_retired" SET NOT NULL;

ALTER TABLE "menu_items" RENAME COLUMN "categories_retired" TO "categories";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261216100000_cat7a_retire_menu_json';

COMMIT;
