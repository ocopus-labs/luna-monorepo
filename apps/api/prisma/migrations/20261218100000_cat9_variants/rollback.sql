-- Reverse of 20261218100000_cat9_variants (rehearsed on pos_test). Drops the
-- variant rows and their outlet overrides and codes. Then:
--   prisma7 migrate resolve --rolled-back 20261218100000_cat9_variants
BEGIN;
SET LOCAL lock_timeout = '15s';
DELETE FROM "catalog_outlet_overrides" WHERE "target_kind" = 'variant';
DELETE FROM "catalog_codes" WHERE "target_kind" = 'variant';
ALTER TABLE "sales_return_lines" DROP COLUMN IF EXISTS "variant_id";
DROP TABLE IF EXISTS "catalog_variant_values";
DROP TABLE IF EXISTS "catalog_variants";
DROP TABLE IF EXISTS "catalog_item_axes";
COMMIT;
