-- Reverse of ml1_franchise_visible_from. HQ reads fall back to the join clip.
BEGIN;
ALTER TABLE "businesses" DROP COLUMN IF EXISTS "franchise_visible_from";
ALTER TABLE "businesses" DROP COLUMN IF EXISTS "owner_since";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261229100000_ml1_franchise_visible_from';
COMMIT;
