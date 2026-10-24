-- CAT-1: relational catalog tables (foundations plan §3.3, §3.8 "CAT-1").
-- Hand-authored and additive. The CREATE/INDEX/FK statements are what
-- `prisma7 migrate diff` generates for schema.prisma (so every name equals
-- Prisma's and `db:check-drift` stays clean); the CHECK constraints and the
-- partial UNIQUE indexes at the end are SQL only (Prisma cannot express them;
-- `migrate diff` ignores both).
--
-- Not created here: variants (catalog_variants, catalog_item_axes,
-- catalog_variant_values, CAT-9) and catalog_item_aliases (CAT-8).
--
-- Nothing reads or writes these tables until CAT-2/CAT-3. The two new
-- menu_items columns are nullable with no default (metadata only); the new
-- menu_items index is on a one-row-per-business table. Restart the API (or
-- RECONNECT PgBouncer) afterwards: a cached `SELECT *` on menu_items can fail
-- once with "cached plan must not change result type".
--
-- Reverse: rollback.sql in this folder (rehearsed on pos_test).
-- NOT applied to staging/prod from this branch.

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $$
BEGIN
  IF to_regclass('public.businesses') IS NULL THEN
    RAISE EXCEPTION 'CAT-1: table businesses missing (FND-1b not applied?)';
  END IF;
  IF to_regclass('public.catalogs') IS NOT NULL THEN
    RAISE EXCEPTION 'CAT-1: table catalogs already exists (already migrated?)';
  END IF;
END $$;

-- Targets of the same-business composite FKs from the outlet service rows:
-- a service's staff member / resource must belong to the row's business.
-- `id` is already unique, so these never fail; both tables are small (one
-- row per member / chair). On prod they may be built CONCURRENTLY first.
CREATE UNIQUE INDEX "business_users_id_business_id_key" ON "business_users"("id", "business_id");
CREATE UNIQUE INDEX "resources_id_business_id_key" ON "resources"("id", "business_id");

-- menu_items stays the per-business catalog head (§3.3, §3.5).
ALTER TABLE "menu_items" ADD COLUMN     "catalog_id" TEXT,
ADD COLUMN     "rows_revision" INTEGER;

CREATE TABLE "catalogs" (
    "id" TEXT NOT NULL,
    "business_id" TEXT,
    "franchise_id" TEXT,
    "price_policy" TEXT NOT NULL DEFAULT 'free',
    "price_band_pct" DECIMAL(5,2),
    "locked_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalogs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog_categories" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "translations" JSONB,
    "image" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "requires_kitchen" BOOLEAN,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_categories_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_items" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "translations" JSONB,
    "image" TEXT,
    "price" DECIMAL(14,4) NOT NULL,
    "mrp" DECIMAL(14,4),
    "is_available" BOOLEAN,
    "is_combo" BOOLEAN NOT NULL DEFAULT false,
    "requires_kitchen" BOOLEAN,
    "tax_code" TEXT,
    "tax_category" TEXT,
    "custom_tax_rate" DECIMAL(6,3),
    "barcode" TEXT,
    "barcode_format" TEXT,
    "sku" TEXT,
    "style_code" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "catalog_items_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_item_food" (
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "is_vegetarian" BOOLEAN,
    "is_vegan" BOOLEAN,
    "is_gluten_free" BOOLEAN,
    "preparation_time" INTEGER,
    "food_cost" DECIMAL(14,4),
    "preparation" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "removals" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "catalog_item_food_pkey" PRIMARY KEY ("catalog_id","item_id")
);

CREATE TABLE "catalog_item_service" (
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "duration_minutes" INTEGER,
    "buffer_before_minutes" INTEGER,
    "buffer_after_minutes" INTEGER,
    "requires_resource" BOOLEAN,
    "commission_type" TEXT,
    "commission_value" DECIMAL(14,4),

    CONSTRAINT "catalog_item_service_pkey" PRIMARY KEY ("catalog_id","item_id")
);

CREATE TABLE "catalog_item_service_staff" (
    "business_id" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "business_user_id" TEXT NOT NULL,

    CONSTRAINT "catalog_item_service_staff_pkey" PRIMARY KEY ("business_id","catalog_id","item_id","business_user_id")
);

CREATE TABLE "catalog_item_service_resources" (
    "business_id" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,

    CONSTRAINT "catalog_item_service_resources_pkey" PRIMARY KEY ("business_id","catalog_id","item_id","resource_id")
);

CREATE TABLE "catalog_combo_components" (
    "catalog_id" TEXT NOT NULL,
    "combo_item_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "component_item_id" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "catalog_combo_components_pkey" PRIMARY KEY ("catalog_id","combo_item_id","position")
);

CREATE TABLE "catalog_option_groups" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "owner_item_id" TEXT,
    "legacy_slot" TEXT,
    "name" TEXT NOT NULL,
    "translations" JSONB,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "multi_select" BOOLEAN NOT NULL DEFAULT false,
    "min_selections" INTEGER,
    "max_selections" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_option_groups_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_options" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "translations" JSONB,
    "price" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "is_default" BOOLEAN,
    "is_available" BOOLEAN,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "catalog_options_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_item_option_groups" (
    "catalog_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "catalog_item_option_groups_pkey" PRIMARY KEY ("catalog_id","item_id","group_id")
);

CREATE TABLE "catalog_groups" (
    "catalog_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "color" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_groups_pkey" PRIMARY KEY ("catalog_id","id")
);

CREATE TABLE "catalog_group_items" (
    "catalog_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "catalog_group_items_pkey" PRIMARY KEY ("catalog_id","group_id","item_id")
);

CREATE TABLE "catalog_pos_tabs" (
    "business_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "reference_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "catalog_pos_tabs_pkey" PRIMARY KEY ("business_id","id")
);

CREATE TABLE "catalog_outlet_overrides" (
    "business_id" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "target_kind" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "price" DECIMAL(14,4),
    "is_available" BOOLEAN,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "catalog_outlet_overrides_pkey" PRIMARY KEY ("business_id","catalog_id","target_kind","target_id")
);

CREATE TABLE "catalog_codes" (
    "scope_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "catalog_id" TEXT NOT NULL,
    "target_kind" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,

    CONSTRAINT "catalog_codes_pkey" PRIMARY KEY ("scope_key","kind","code")
);

CREATE TABLE "catalog_backfill_leftovers" (
    "id" BIGSERIAL NOT NULL,
    "business_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_backfill_leftovers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "catalogs_business_id_key" ON "catalogs"("business_id");

CREATE UNIQUE INDEX "catalogs_franchise_id_key" ON "catalogs"("franchise_id");

CREATE INDEX "catalog_categories_catalog_id_sort_order_idx" ON "catalog_categories"("catalog_id", "sort_order");

CREATE INDEX "catalog_items_catalog_id_category_id_sort_order_idx" ON "catalog_items"("catalog_id", "category_id", "sort_order");

CREATE INDEX "catalog_item_service_staff_business_user_id_idx" ON "catalog_item_service_staff"("business_user_id");

CREATE INDEX "catalog_item_service_staff_catalog_id_item_id_idx" ON "catalog_item_service_staff"("catalog_id", "item_id");

CREATE INDEX "catalog_item_service_resources_resource_id_idx" ON "catalog_item_service_resources"("resource_id");

CREATE INDEX "catalog_item_service_resources_catalog_id_item_id_idx" ON "catalog_item_service_resources"("catalog_id", "item_id");

CREATE INDEX "catalog_combo_components_catalog_id_component_item_id_idx" ON "catalog_combo_components"("catalog_id", "component_item_id");

CREATE INDEX "catalog_options_catalog_id_group_id_sort_order_idx" ON "catalog_options"("catalog_id", "group_id", "sort_order");

CREATE INDEX "catalog_item_option_groups_catalog_id_group_id_idx" ON "catalog_item_option_groups"("catalog_id", "group_id");

CREATE INDEX "catalog_group_items_catalog_id_item_id_idx" ON "catalog_group_items"("catalog_id", "item_id");

CREATE INDEX "catalog_outlet_overrides_catalog_id_target_kind_target_id_idx" ON "catalog_outlet_overrides"("catalog_id", "target_kind", "target_id");

CREATE INDEX "catalog_codes_catalog_id_target_kind_target_id_idx" ON "catalog_codes"("catalog_id", "target_kind", "target_id");

CREATE INDEX "catalog_pos_tabs_catalog_id_idx" ON "catalog_pos_tabs"("catalog_id");

CREATE INDEX "catalog_backfill_leftovers_business_id_idx" ON "catalog_backfill_leftovers"("business_id");

CREATE INDEX "menu_items_catalog_id_idx" ON "menu_items"("catalog_id");

ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_franchise_id_fkey" FOREIGN KEY ("franchise_id") REFERENCES "franchises"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "catalog_categories" ADD CONSTRAINT "catalog_categories_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_catalog_id_category_id_fkey" FOREIGN KEY ("catalog_id", "category_id") REFERENCES "catalog_categories"("catalog_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "catalog_item_food" ADD CONSTRAINT "catalog_item_food_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service" ADD CONSTRAINT "catalog_item_service_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_staff" ADD CONSTRAINT "catalog_item_service_staff_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_staff" ADD CONSTRAINT "catalog_item_service_staff_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_staff" ADD CONSTRAINT "catalog_item_service_staff_business_user_id_business_id_fkey" FOREIGN KEY ("business_user_id", "business_id") REFERENCES "business_users"("id", "business_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_resources" ADD CONSTRAINT "catalog_item_service_resources_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_resources" ADD CONSTRAINT "catalog_item_service_resources_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_service_resources" ADD CONSTRAINT "catalog_item_service_resources_resource_id_business_id_fkey" FOREIGN KEY ("resource_id", "business_id") REFERENCES "resources"("id", "business_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_combo_components" ADD CONSTRAINT "catalog_combo_components_catalog_id_combo_item_id_fkey" FOREIGN KEY ("catalog_id", "combo_item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_combo_components" ADD CONSTRAINT "catalog_combo_components_catalog_id_component_item_id_fkey" FOREIGN KEY ("catalog_id", "component_item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "catalog_option_groups" ADD CONSTRAINT "catalog_option_groups_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_option_groups" ADD CONSTRAINT "catalog_option_groups_catalog_id_owner_item_id_fkey" FOREIGN KEY ("catalog_id", "owner_item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_options" ADD CONSTRAINT "catalog_options_catalog_id_group_id_fkey" FOREIGN KEY ("catalog_id", "group_id") REFERENCES "catalog_option_groups"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_option_groups" ADD CONSTRAINT "catalog_item_option_groups_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_item_option_groups" ADD CONSTRAINT "catalog_item_option_groups_catalog_id_group_id_fkey" FOREIGN KEY ("catalog_id", "group_id") REFERENCES "catalog_option_groups"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_groups" ADD CONSTRAINT "catalog_groups_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_group_items" ADD CONSTRAINT "catalog_group_items_catalog_id_group_id_fkey" FOREIGN KEY ("catalog_id", "group_id") REFERENCES "catalog_groups"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_group_items" ADD CONSTRAINT "catalog_group_items_catalog_id_item_id_fkey" FOREIGN KEY ("catalog_id", "item_id") REFERENCES "catalog_items"("catalog_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_pos_tabs" ADD CONSTRAINT "catalog_pos_tabs_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_pos_tabs" ADD CONSTRAINT "catalog_pos_tabs_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_outlet_overrides" ADD CONSTRAINT "catalog_outlet_overrides_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_outlet_overrides" ADD CONSTRAINT "catalog_outlet_overrides_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_codes" ADD CONSTRAINT "catalog_codes_catalog_id_fkey" FOREIGN KEY ("catalog_id") REFERENCES "catalogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "catalog_backfill_leftovers" ADD CONSTRAINT "catalog_backfill_leftovers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── SQL-only constraints (not in schema.prisma) ─────────────────────────

-- A catalog belongs to exactly one business (local) or one franchise (brand).
ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_owner_check"
  CHECK (num_nonnulls("business_id", "franchise_id") = 1);
ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_price_policy_check"
  CHECK ("price_policy" IN ('free', 'band', 'locked'));
ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_price_band_pct_check"
  CHECK (
    ("price_band_pct" IS NULL OR ("price_band_pct" >= 0 AND "price_band_pct" <= 100))
    AND ("price_policy" <> 'band' OR "price_band_pct" IS NOT NULL)
  );

-- Inline option lists (sizes / spiceLevels / addOns) belong to one item.
ALTER TABLE "catalog_option_groups" ADD CONSTRAINT "catalog_option_groups_legacy_slot_check"
  CHECK (
    "legacy_slot" IS NULL
    OR ("legacy_slot" IN ('sizes', 'spiceLevels', 'addOns') AND "owner_item_id" IS NOT NULL)
  );

ALTER TABLE "catalog_pos_tabs" ADD CONSTRAINT "catalog_pos_tabs_type_check"
  CHECK ("type" IN ('category', 'group'));

ALTER TABLE "catalog_outlet_overrides" ADD CONSTRAINT "catalog_outlet_overrides_target_kind_check"
  CHECK ("target_kind" IN ('item', 'option', 'variant'));

ALTER TABLE "catalog_codes" ADD CONSTRAINT "catalog_codes_kind_check"
  CHECK ("kind" IN ('sku', 'barcode'));
ALTER TABLE "catalog_codes" ADD CONSTRAINT "catalog_codes_target_kind_check"
  CHECK ("target_kind" IN ('item', 'variant'));
ALTER TABLE "catalog_codes" ADD CONSTRAINT "catalog_codes_scope_key_check"
  CHECK ("scope_key" ~ '^[fb]:.+$');

-- Live barcodes and SKUs are unique per catalog; archived items free theirs.
CREATE UNIQUE INDEX "catalog_items_catalog_id_barcode_key"
  ON "catalog_items"("catalog_id", "barcode")
  WHERE "barcode" IS NOT NULL AND "archived_at" IS NULL;
CREATE UNIQUE INDEX "catalog_items_catalog_id_sku_key"
  ON "catalog_items"("catalog_id", "sku")
  WHERE "sku" IS NOT NULL AND "archived_at" IS NULL;

-- One inline group per (item, slot).
CREATE UNIQUE INDEX "catalog_option_groups_catalog_id_owner_item_id_legacy_slot_key"
  ON "catalog_option_groups"("catalog_id", "owner_item_id", "legacy_slot")
  WHERE "owner_item_id" IS NOT NULL;

COMMIT;
