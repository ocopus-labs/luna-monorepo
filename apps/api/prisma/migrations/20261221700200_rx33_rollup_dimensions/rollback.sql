-- Rollback of 20261221700200_rx33_rollup_dimensions (manual, never run by
-- `migrate deploy`). Rows split by variant/salesperson would collide under
-- the old key, so the item rows are dropped and their days marked for a
-- recompute (the processor/nightly repair or rebuild-sales-daily.ts rebuild
-- them; until then reports read those days live).
BEGIN;
DELETE FROM "sales_daily_items";
DELETE FROM "sales_daily_days";
ALTER TABLE "sales_daily_days" DROP COLUMN "dimensions_version";
ALTER TABLE "sales_daily_items"
  DROP CONSTRAINT "sales_daily_items_pkey",
  DROP COLUMN "variant_id",
  DROP COLUMN "sales_staff_id",
  DROP COLUMN "line_discount",
  DROP COLUMN "variant_label",
  DROP COLUMN "sku",
  ADD CONSTRAINT "sales_daily_items_pkey" PRIMARY KEY
    ("business_id", "business_day", "currency", "item_key", "category_key");
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261221700200_rx33_rollup_dimensions';
COMMIT;
