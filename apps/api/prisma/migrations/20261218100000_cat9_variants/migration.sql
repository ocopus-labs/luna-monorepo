-- CAT-9: variants as a first-class catalog concept (foundations plan §3.3,
-- §3.8 "CAT-9"). Hand-authored, additive: three new, empty tables.
--
-- A variant is a SKU of an item (size × colour): its own price (NULL = the
-- item's), MRP (NULL = the item's), availability (NULL = available), SKU and
-- barcode. Codes are also registered in catalog_codes (target_kind
-- 'variant', allowed since 20261213100000_catalog_rows), which is what makes
-- item and variant codes unique together per scope; the partial uniques here
-- are the per-catalog backstop, as on catalog_items.
--
-- - catalog_item_axes (catalog_id, item_id, key): the axes an item's variants
--   are told apart by, with a display label and position.
-- - catalog_variants (catalog_id, id): the variant; FK to its item, CASCADE.
-- - catalog_variant_values (catalog_id, variant_id, axis_key): a variant's
--   value on one axis; FK to the variant, CASCADE.
-- - Keyed by catalog_id like every catalog row: not tenant models (a brand
--   catalog is shared by its outlets); read through CatalogScope. Outlet
--   overrides of a variant use catalog_outlet_overrides (target_kind
--   'variant', allowed since 20261213100000_catalog_rows).
--
-- - sales_return_lines.variant_id (ORD-4's return lines): the variant a
--   returned order line sold, NULL for every existing row (additive). Stock
--   goes back through the line's pinned snapshot, already per variant.
--
-- Reverse: rollback.sql in this folder (rehearsed on pos_test).
-- Not applied to staging/prod by this PR.

BEGIN;

SET LOCAL lock_timeout = '15s';

CREATE TABLE "catalog_item_axes" (
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "catalog_item_axes_pkey" PRIMARY KEY ("catalog_id","item_id","key")
);

CREATE TABLE "catalog_variants" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "sku" TEXT,
    "barcode" TEXT,
    "barcode_format" TEXT,
    "price" DECIMAL(14,4),
    "mrp" DECIMAL(14,4),
    "is_available" BOOLEAN,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_variants_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_variant_values" (
    "catalog_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "axis_key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "catalog_variant_values_pkey" PRIMARY KEY ("catalog_id","variant_id","axis_key")
);

CREATE INDEX "catalog_variants_catalog_id_item_id_sort_order_idx" ON "catalog_variants"("catalog_id", "item_id", "sort_order");

ALTER TABLE "catalog_item_axes" ADD CONSTRAINT "catalog_item_axes_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_variants" ADD CONSTRAINT "catalog_variants_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_variants" ADD CONSTRAINT "catalog_variants_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_variant_values" ADD CONSTRAINT "catalog_variant_values_catalog_id_variant_id_fkey" FOREIGN KEY ("catalog_id", "variant_id") REFERENCES "catalog_variants"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sales_return_lines" ADD COLUMN "variant_id" TEXT;

-- SQL-only rules (not expressible in the Prisma schema).
ALTER TABLE "catalog_variants" ADD CONSTRAINT "catalog_variants_price_check"
  CHECK ("price" IS NULL OR "price" >= 0);
ALTER TABLE "catalog_variants" ADD CONSTRAINT "catalog_variants_mrp_check"
  CHECK ("mrp" IS NULL OR "mrp" >= 0);

CREATE UNIQUE INDEX "catalog_variants_catalog_id_barcode_key" ON "catalog_variants"("catalog_id", "barcode") WHERE "barcode" IS NOT NULL;
CREATE UNIQUE INDEX "catalog_variants_catalog_id_sku_key" ON "catalog_variants"("catalog_id", "sku") WHERE "sku" IS NOT NULL;

COMMIT;
