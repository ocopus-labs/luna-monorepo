-- CAT-7b (foundations plan §3.8): drop the retired menu JSON.
--
-- CAT-7a (20261216100000_cat7a_retire_menu_json) renamed
-- menu_items.categories to categories_retired and stopped every read and
-- write of it; the relational catalog rows are the only source of truth.
-- This drops the column. ONE-WAY: there is no rollback.sql. The data is
-- archived before this runs (a full pg_dump plus a copy of just this column,
-- kept 30 days; see the pos/staging apply script), and
-- catalog_backfill_leftovers is deleted 30 days after this migration by the
-- `catalog-leftovers` retention sweep.
--
-- Deploy order: stop every API instance (a pre-CAT-7b build still selects
-- the column through Prisma) -> migrate -> start this build.

ALTER TABLE "menu_items" DROP COLUMN "categories_retired";
