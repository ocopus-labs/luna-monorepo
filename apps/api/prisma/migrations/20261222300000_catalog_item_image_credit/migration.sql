-- Scan product suggestion: who to credit for an item photo copied from a
-- public product database ("Open Food Facts contributors, CC BY-SA").
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- One nullable column on catalog_items, no default, no backfill: a metadata
-- only change (no table rewrite). NULL = our own photo (or none).
--
-- Rollback = ALTER TABLE "catalog_items" DROP COLUMN "image_credit".
-- Not applied to staging/prod by this PR.

ALTER TABLE "catalog_items" ADD COLUMN IF NOT EXISTS "image_credit" TEXT;
