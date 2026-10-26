-- RX-33 retail rollup dimensions (retail-erp-plan §6 lane E row 33).
--
--  1. sales_daily_items gains the line's variant (`items[].variantId`) and
--     salesperson (`items[].soldBy`, else `orders.sales_staff_id`) as key
--     columns, '' for none (like `category_key`), so a day's item rows split
--     by variant and seller and still sum to the same item totals. It also
--     keeps what came off the lines before the order discount
--     (`line_discount`: RX-20 line discount + RX-21 scheme shares) and the
--     latest variant label and SKU the variant was sold under.
--  2. The primary key widens to the two new key columns.
--  3. sales_daily_days.dimensions_version: 1 once the day was recomputed
--     with the dimensions (`recomputeSalesDay` always writes 1). Readers of
--     the new dimensions trust only version-1 days and read every other day
--     live, so a day rolled up before this migration can never report its
--     sales under "no salesperson" (the existing figures and item readers
--     are unaffected: version 0 rows still hold the right item totals).
--     `scripts/rebuild-sales-daily.ts --apply` upgrades past days.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). ADD COLUMN with a
-- constant default is catalog-only; the primary key is rebuilt (one index
-- build over `sales_daily_items`, a rollup table, small). Rollback: see
-- rollback.sql. Not applied to staging/prod by this PR.

-- 1. The dimensions.
ALTER TABLE "sales_daily_items"
  ADD COLUMN "variant_id" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "sales_staff_id" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "line_discount" DECIMAL NOT NULL DEFAULT 0,
  ADD COLUMN "variant_label" TEXT,
  ADD COLUMN "sku" TEXT;

-- 2. The key.
ALTER TABLE "sales_daily_items"
  DROP CONSTRAINT "sales_daily_items_pkey",
  ADD CONSTRAINT "sales_daily_items_pkey" PRIMARY KEY
    ("business_id", "business_day", "currency", "item_key", "category_key",
     "variant_id", "sales_staff_id");

-- 3. Which days carry them.
ALTER TABLE "sales_daily_days"
  ADD COLUMN "dimensions_version" INTEGER NOT NULL DEFAULT 0;
