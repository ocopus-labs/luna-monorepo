-- CAT-8b rollback: the exact reverse of migration.sql in this folder. Drops
-- catalog_item_aliases (reports stop grouping adopted items under their
-- brand item; the adopted items stay archived and their recipes stay on the
-- brand item) and deletes this migration's _prisma_migrations row so
-- `migrate deploy` would apply it again. Restart the API (or RECONNECT
-- PgBouncer) afterwards. Rehearsed on pos_test.

BEGIN;

SET LOCAL lock_timeout = '15s';

DROP TABLE IF EXISTS "catalog_item_aliases";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215100000_cat8b_item_aliases';

COMMIT;
