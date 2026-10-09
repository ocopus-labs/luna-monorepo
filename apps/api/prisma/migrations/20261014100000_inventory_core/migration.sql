-- Inventory phase A: the menu <-> stock coupling (inventory-brief §6, §11).
--
-- Hand-authored (the dev DB has drift; never `migrate dev`). Additive and
-- re-runnable: every step is guarded, so `prisma db execute` can apply it
-- again after an edit.
--
--  1. inventory_items: base units (g, ml, pc) as Decimal, kind, yield,
--     tolerance fields, track_stock, gates_availability, the composite
--     (restaurant_id, id) key the new foreign keys point at.
--  2. inventory_item_units, recipes, recipe_lines, catalog_stock_state.
--  3. Recipe backfill from the menu JSON `items[].ingredients[]`, joined on the
--     same tenant only; a unit outside the ingredient's family keeps today's
--     behaviour and flags the recipe `needs_review`. Dropped lines are listed
--     in `_inventory_backfill_report`.
--  4. stock_transactions: the ledger columns, backfilled from `type`.
--  5. purchase_order_items: restaurant_id + composite FK (BE-INV-02).

-- ── 0. Unit factors (legacy unit -> base) ──────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.inv_base_unit(u text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(coalesce(u, ''))
    WHEN 'kg' THEN 'g' WHEN 'g' THEN 'g' WHEN 'mg' THEN 'g'
    WHEN 'l' THEN 'ml' WHEN 'ml' THEN 'ml'
    WHEN 'piece' THEN 'pc' WHEN 'pc' THEN 'pc' WHEN 'dozen' THEN 'pc'
    WHEN 'box' THEN 'pc' WHEN 'pack' THEN 'pc' WHEN 'bottle' THEN 'pc'
    WHEN 'can' THEN 'pc' WHEN 'bag' THEN 'pc'
    ELSE NULL END
$$;

CREATE OR REPLACE FUNCTION pg_temp.inv_factor(u text) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE lower(coalesce(u, ''))
    WHEN 'kg' THEN 1000 WHEN 'g' THEN 1 WHEN 'mg' THEN 0.001
    WHEN 'l' THEN 1000 WHEN 'ml' THEN 1
    WHEN 'dozen' THEN 12
    WHEN 'piece' THEN 1 WHEN 'pc' THEN 1 WHEN 'box' THEN 1 WHEN 'pack' THEN 1
    WHEN 'bottle' THEN 1 WHEN 'can' THEN 1 WHEN 'bag' THEN 1
    ELSE NULL END
$$;

-- ── 1. inventory_items ─────────────────────────────────────────────────
-- Legacy columns widen to (14,3)/(14,2): base grams of a large store room no
-- longer fit (10,3).
ALTER TABLE "inventory_items"
    ALTER COLUMN "current_stock" TYPE DECIMAL(14,3),
    ALTER COLUMN "minimum_stock" TYPE DECIMAL(14,3),
    ALTER COLUMN "cost_per_unit" TYPE DECIMAL(14,2),
    ALTER COLUMN "total_value" TYPE DECIMAL(14,2);

ALTER TABLE "inventory_items"
    ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'raw',
    ADD COLUMN IF NOT EXISTS "base_unit" TEXT NOT NULL DEFAULT 'pc',
    ADD COLUMN IF NOT EXISTS "display_unit" TEXT NOT NULL DEFAULT 'piece',
    ADD COLUMN IF NOT EXISTS "stock_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "par_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "avg_cost_base" DECIMAL(14,6) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "last_cost_base" DECIMAL(14,6),
    ADD COLUMN IF NOT EXISTS "yield_pct" DECIMAL(5,2) NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS "tolerance_pct" DECIMAL(5,2),
    ADD COLUMN IF NOT EXISTS "tolerance_abs_base" DECIMAL(14,3),
    ADD COLUMN IF NOT EXISTS "track_stock" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS "gates_availability" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS "restock_on_return" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "last_counted_at" TIMESTAMPTZ(3);

-- Backfill once (rows still at the column defaults with a legacy unit). An
-- unknown legacy unit is treated as a count (pc, x1).
UPDATE "inventory_items" AS i
SET "base_unit" = coalesce(pg_temp.inv_base_unit(i."unit"), 'pc'),
    "display_unit" = CASE
        WHEN pg_temp.inv_base_unit(i."unit") IS NULL THEN 'piece'
        ELSE lower(i."unit") END,
    "stock_base" = round(i."current_stock" * coalesce(pg_temp.inv_factor(i."unit"), 1), 3),
    "par_base" = round(i."minimum_stock" * coalesce(pg_temp.inv_factor(i."unit"), 1), 3),
    "avg_cost_base" = round(i."cost_per_unit" / coalesce(pg_temp.inv_factor(i."unit"), 1), 6),
    "last_cost_base" = CASE WHEN i."cost_per_unit" > 0
        THEN round(i."cost_per_unit" / coalesce(pg_temp.inv_factor(i."unit"), 1), 6) END,
    "kind" = CASE WHEN i."category" IN ('packaging', 'cleaning', 'equipment') THEN 'supply' ELSE 'raw' END,
    "gates_availability" = i."category" NOT IN ('packaging', 'cleaning', 'equipment')
WHERE i."stock_base" = 0 AND i."par_base" = 0 AND i."avg_cost_base" = 0;

-- Sales may take stock below zero (D4: a sale is never blocked on the
-- number; it shows "Count needed"). The 2026-04 CHECK (current_stock >= 0)
-- made that path fail; manual waste/remove still refuse below zero in the
-- ledger writer.
ALTER TABLE "inventory_items" DROP CONSTRAINT IF EXISTS "inventory_items_current_stock_check";

-- Status is derived from the base columns from now on (BE-INV-10).
UPDATE "inventory_items"
SET "status" = CASE
    WHEN "stock_base" <= 0 THEN 'out_of_stock'
    WHEN "stock_base" <= "par_base" THEN 'low_stock'
    ELSE 'in_stock' END
WHERE "is_active" = true AND "status" <> 'discontinued';

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_restaurant_id_id_key') THEN
        ALTER TABLE "inventory_items"
            ADD CONSTRAINT "inventory_items_restaurant_id_id_key" UNIQUE ("restaurant_id", "id");
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_kind_check') THEN
        ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_kind_check"
            CHECK ("kind" IN ('raw', 'prep', 'retail', 'supply'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_base_unit_check') THEN
        ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_base_unit_check"
            CHECK ("base_unit" IN ('g', 'ml', 'pc'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_yield_pct_check') THEN
        ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_yield_pct_check"
            CHECK ("yield_pct" >= 1 AND "yield_pct" <= 100);
    END IF;
END $$;

-- ── 2. New tables ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "inventory_item_units" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "factor_base" DECIMAL(14,6) NOT NULL,
    "is_purchase_default" BOOLEAN NOT NULL DEFAULT false,
    "is_count_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inventory_item_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inventory_item_units_factor_check" CHECK ("factor_base" > 0),
    CONSTRAINT "inventory_item_units_name_check" CHECK (length("name") BETWEEN 1 AND 30),
    CONSTRAINT "inventory_item_units_restaurant_id_inventory_item_id_fkey"
        FOREIGN KEY ("restaurant_id", "inventory_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "inventory_item_units_restaurant_id_inventory_item_id_idx"
    ON "inventory_item_units"("restaurant_id", "inventory_item_id");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_item_units_item_name_key"
    ON "inventory_item_units"("inventory_item_id", lower("name"));

CREATE TABLE IF NOT EXISTS "recipes" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "menu_item_id" TEXT,
    "option_id" TEXT,
    "inventory_item_id" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'base',
    "scale_factor" DECIMAL(6,3),
    "yield_base" DECIMAL(14,3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "stop_when_out" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recipes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recipes_owner_type_check" CHECK ("owner_type" IN ('catalog_item', 'catalog_option', 'prep_item')),
    CONSTRAINT "recipes_mode_check" CHECK ("mode" IN ('base', 'scale', 'add', 'replace')),
    CONSTRAINT "recipes_scale_check" CHECK (
        ("mode" = 'scale' AND "scale_factor" IS NOT NULL AND "scale_factor" > 0)
        OR ("mode" <> 'scale' AND "scale_factor" IS NULL)),
    CONSTRAINT "recipes_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
        REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "recipes_prep_item_fkey" FOREIGN KEY ("restaurant_id", "inventory_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recipes_restaurant_id_id_key') THEN
        ALTER TABLE "recipes" ADD CONSTRAINT "recipes_restaurant_id_id_key" UNIQUE ("restaurant_id", "id");
    END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "recipes_owner_key"
    ON "recipes"("restaurant_id", "owner_type", "menu_item_id", "option_id") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX IF NOT EXISTS "recipes_prep_item_key"
    ON "recipes"("restaurant_id", "inventory_item_id") WHERE "owner_type" = 'prep_item';
CREATE INDEX IF NOT EXISTS "recipes_restaurant_id_menu_item_id_idx" ON "recipes"("restaurant_id", "menu_item_id");
CREATE INDEX IF NOT EXISTS "recipes_restaurant_id_option_id_idx" ON "recipes"("restaurant_id", "option_id");

CREATE TABLE IF NOT EXISTS "recipe_lines" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "recipe_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL,
    "yield_pct_override" DECIMAL(5,2),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "recipe_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recipe_lines_qty_check" CHECK ("qty" > 0 AND "qty_base" > 0),
    CONSTRAINT "recipe_lines_yield_check" CHECK ("yield_pct_override" IS NULL OR ("yield_pct_override" >= 1 AND "yield_pct_override" <= 100)),
    -- A line's tenant is its recipe's tenant (composite key).
    CONSTRAINT "recipe_lines_restaurant_id_recipe_id_fkey" FOREIGN KEY ("restaurant_id", "recipe_id")
        REFERENCES "recipes"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- Same tenant at the database level: a line can't name another
    -- business's ingredient. NO ACTION (not RESTRICT) so a tenant delete that
    -- cascades through both tables still succeeds.
    CONSTRAINT "recipe_lines_restaurant_id_inventory_item_id_fkey"
        FOREIGN KEY ("restaurant_id", "inventory_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
-- Re-runs over an earlier draft of this table get the composite key too.
ALTER TABLE "recipe_lines" DROP CONSTRAINT IF EXISTS "recipe_lines_recipe_id_fkey";
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recipe_lines_restaurant_id_recipe_id_fkey') THEN
        ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_restaurant_id_recipe_id_fkey"
            FOREIGN KEY ("restaurant_id", "recipe_id")
            REFERENCES "recipes"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "recipe_lines_recipe_id_inventory_item_id_key"
    ON "recipe_lines"("recipe_id", "inventory_item_id");
CREATE INDEX IF NOT EXISTS "recipe_lines_restaurant_id_inventory_item_id_idx"
    ON "recipe_lines"("restaurant_id", "inventory_item_id");

CREATE TABLE IF NOT EXISTS "catalog_stock_state" (
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL DEFAULT '',
    "option_id" TEXT NOT NULL DEFAULT '',
    "portions" DECIMAL(12,3) NOT NULL,
    "state" TEXT NOT NULL,
    "limiting_item_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "catalog_stock_state_pkey" PRIMARY KEY ("restaurant_id", "menu_item_id", "option_id"),
    CONSTRAINT "catalog_stock_state_state_check" CHECK ("state" IN ('ok', 'low', 'out')),
    CONSTRAINT "catalog_stock_state_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
        REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- ── 3. Recipe backfill from the menu JSON ─────────────────────────────
CREATE TABLE IF NOT EXISTS "_inventory_backfill_report" (
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT,
    "inventory_item_id" TEXT,
    "issue" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The menu row each business reads (MenuService.getMenu: the oldest).
DROP TABLE IF EXISTS pg_temp."_inv_menu_lines";
CREATE TEMP TABLE "_inv_menu_lines" AS
WITH menus AS (
    SELECT DISTINCT ON (m."restaurant_id") m."restaurant_id", m."categories"
    FROM "menu_items" m
    ORDER BY m."restaurant_id", m."created_at" ASC
), items AS (
    SELECT menus."restaurant_id", it.value AS item
    FROM menus,
         jsonb_array_elements(CASE WHEN jsonb_typeof(menus."categories"->'items') = 'array'
                                   THEN menus."categories"->'items' ELSE '[]'::jsonb END) AS it
)
SELECT items."restaurant_id",
       items.item->>'id' AS menu_item_id,
       ing.value->>'inventoryItemId' AS inventory_item_id,
       CASE WHEN (ing.value->>'quantityUsed') ~ '^[0-9]+(\.[0-9]+)?$'
            THEN (ing.value->>'quantityUsed')::numeric ELSE NULL END AS qty,
       lower(coalesce(ing.value->>'unit', '')) AS unit,
       ing.ordinality::int AS sort_order
FROM items,
     jsonb_array_elements(CASE WHEN jsonb_typeof(items.item->'ingredients') = 'array'
                               THEN items.item->'ingredients' ELSE '[]'::jsonb END)
         WITH ORDINALITY AS ing(value, ordinality)
WHERE items.item->>'id' IS NOT NULL;

-- Lines that can't become recipe lines: another tenant's (or a missing)
-- ingredient, or no usable quantity.
INSERT INTO "_inventory_backfill_report" ("restaurant_id", "menu_item_id", "inventory_item_id", "issue")
SELECT l."restaurant_id", l.menu_item_id, l.inventory_item_id,
       CASE WHEN l.qty IS NULL OR l.qty <= 0 THEN 'no_quantity'
            ELSE 'ingredient_not_in_business' END
FROM "_inv_menu_lines" l
LEFT JOIN "inventory_items" i ON i."id" = l.inventory_item_id AND i."restaurant_id" = l."restaurant_id"
WHERE (i."id" IS NULL OR l.qty IS NULL OR l.qty <= 0)
  AND NOT EXISTS (
      SELECT 1 FROM "recipes" r
      WHERE r."restaurant_id" = l."restaurant_id" AND r."owner_type" = 'catalog_item'
        AND r."menu_item_id" = l.menu_item_id AND r."option_id" IS NULL);

-- One base recipe per catalog item that has at least one usable line.
INSERT INTO "recipes" ("id", "restaurant_id", "owner_type", "menu_item_id", "option_id", "mode", "needs_review", "updated_at")
SELECT gen_random_uuid()::text, l."restaurant_id", 'catalog_item', l.menu_item_id, NULL, 'base',
       bool_or(pg_temp.inv_base_unit(l.unit) IS DISTINCT FROM i."base_unit"),
       CURRENT_TIMESTAMP
FROM "_inv_menu_lines" l
JOIN "inventory_items" i ON i."id" = l.inventory_item_id AND i."restaurant_id" = l."restaurant_id"
WHERE l.qty > 0
GROUP BY l."restaurant_id", l.menu_item_id
ON CONFLICT DO NOTHING;

-- Lines, one per (recipe, ingredient). In the family: converted exactly.
-- Outside it (or an unknown unit): today's behaviour, the quantity read in
-- the ingredient's own legacy unit; the recipe is flagged needs_review.
INSERT INTO "recipe_lines" ("id", "restaurant_id", "recipe_id", "inventory_item_id", "qty", "unit", "qty_base", "sort_order")
SELECT gen_random_uuid()::text, r."restaurant_id", r."id", agg.inventory_item_id,
       agg.qty, agg.unit, agg.qty_base, agg.sort_order
FROM (
    SELECT l."restaurant_id", l.menu_item_id, l.inventory_item_id,
           sum(l.qty) AS qty,
           CASE WHEN count(DISTINCT l.unit) = 1 AND min(l.unit) <> '' THEN min(l.unit)
                ELSE min(i."display_unit") END AS unit,
           round(sum(l.qty * CASE
               WHEN pg_temp.inv_base_unit(l.unit) = i."base_unit" THEN pg_temp.inv_factor(l.unit)
               ELSE coalesce(pg_temp.inv_factor(i."unit"), 1) END), 3) AS qty_base,
           min(l.sort_order) AS sort_order
    FROM "_inv_menu_lines" l
    JOIN "inventory_items" i ON i."id" = l.inventory_item_id AND i."restaurant_id" = l."restaurant_id"
    WHERE l.qty > 0
    GROUP BY l."restaurant_id", l.menu_item_id, l.inventory_item_id
) agg
JOIN "recipes" r ON r."restaurant_id" = agg."restaurant_id" AND r."owner_type" = 'catalog_item'
                AND r."menu_item_id" = agg.menu_item_id AND r."option_id" IS NULL
WHERE agg.qty_base > 0
  AND NOT EXISTS (SELECT 1 FROM "recipe_lines" x WHERE x."recipe_id" = r."id" AND x."inventory_item_id" = agg.inventory_item_id);

INSERT INTO "_inventory_backfill_report" ("restaurant_id", "menu_item_id", "inventory_item_id", "issue")
SELECT r."restaurant_id", r."menu_item_id", NULL, 'needs_review_unit_mismatch'
FROM "recipes" r
WHERE r."needs_review" = true
  AND NOT EXISTS (SELECT 1 FROM "_inventory_backfill_report" b
                  WHERE b."restaurant_id" = r."restaurant_id" AND b."menu_item_id" = r."menu_item_id"
                    AND b."issue" = 'needs_review_unit_mismatch');

DROP TABLE IF EXISTS pg_temp."_inv_menu_lines";

-- The blob's `ingredients` (with per-ingredient costs) and `foodCost` are
-- now recipes and a computed read (BE-INV-09); left in the JSON they would
-- reach STAFF through GET …/menu (D19). Strip them from every item.
UPDATE "menu_items" m
SET "categories" = jsonb_set(
        m."categories", '{items}',
        (SELECT coalesce(jsonb_agg((it.value - 'ingredients' - 'foodCost') ORDER BY it.ordinality), '[]'::jsonb)
         FROM jsonb_array_elements(m."categories"->'items') WITH ORDINALITY AS it(value, ordinality)))
WHERE jsonb_typeof(m."categories"->'items') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(m."categories"->'items') AS x(v)
              WHERE x.v ? 'ingredients' OR x.v ? 'foodCost');

-- ── 4. stock_transactions: the ledger ─────────────────────────────────
ALTER TABLE "stock_transactions"
    ALTER COLUMN "quantity" TYPE DECIMAL(14,3),
    ALTER COLUMN "previous_stock" TYPE DECIMAL(14,3),
    ALTER COLUMN "new_stock" TYPE DECIMAL(14,3);

ALTER TABLE "stock_transactions"
    ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'adjust',
    ADD COLUMN IF NOT EXISTS "qty_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "stock_after_base" DECIMAL(14,3),
    ADD COLUMN IF NOT EXISTS "unit_cost_base" DECIMAL(14,6),
    ADD COLUMN IF NOT EXISTS "value" DECIMAL(14,2),
    ADD COLUMN IF NOT EXISTS "source_type" TEXT,
    ADD COLUMN IF NOT EXISTS "source_id" TEXT,
    ADD COLUMN IF NOT EXISTS "order_id" TEXT,
    ADD COLUMN IF NOT EXISTS "order_line_id" TEXT,
    ADD COLUMN IF NOT EXISTS "recipe_id" TEXT,
    ADD COLUMN IF NOT EXISTS "recipe_version" INTEGER,
    ADD COLUMN IF NOT EXISTS "reason_code" TEXT,
    ADD COLUMN IF NOT EXISTS "stock_override" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "within_tolerance" BOOLEAN,
    ADD COLUMN IF NOT EXISTS "performed_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "approved_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;

-- Backfill rows written before the ledger (qty_base still 0).
UPDATE "stock_transactions" AS t
SET "kind" = CASE
        WHEN t."type" = 'remove' AND t."reason" LIKE 'Auto-deduct for order %' THEN 'sale'
        WHEN t."type" IN ('add', 'remove', 'waste', 'adjust') THEN t."type"
        ELSE 'adjust' END,
    "qty_base" = round(CASE
        WHEN t."type" = 'add' THEN t."quantity"
        WHEN t."type" IN ('remove', 'waste') THEN -t."quantity"
        ELSE t."new_stock" - t."previous_stock" END
        * coalesce(pg_temp.inv_factor(i."unit"), 1), 3),
    "stock_after_base" = round(t."new_stock" * coalesce(pg_temp.inv_factor(i."unit"), 1), 3),
    "order_id" = CASE WHEN t."type" = 'remove' AND t."reason" LIKE 'Auto-deduct for order %'
        THEN t."reference" END,
    "source_type" = CASE WHEN t."type" = 'remove' AND t."reason" LIKE 'Auto-deduct for order %'
        THEN 'order_line' ELSE 'manual' END
FROM "inventory_items" i
WHERE i."id" = t."inventory_item_id" AND i."restaurant_id" = t."restaurant_id"
  AND t."qty_base" = 0 AND t."source_type" IS NULL;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_transactions_kind_check') THEN
        ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_kind_check"
            CHECK ("kind" IN ('sale', 'sale_reversal', 'waste', 'receive', 'add', 'remove', 'adjust',
                              'count_variance', 'production_in', 'production_out', 'return_restock'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "stock_transactions_restaurant_id_idempotency_key_key"
    ON "stock_transactions"("restaurant_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "stock_transactions_restaurant_id_order_id_order_line_id_inventory_item_id_idx"
    ON "stock_transactions"("restaurant_id", "order_id", "order_line_id", "inventory_item_id");
CREATE INDEX IF NOT EXISTS "stock_transactions_restaurant_id_order_line_id_idx"
    ON "stock_transactions"("restaurant_id", "order_line_id");
CREATE INDEX IF NOT EXISTS "stock_transactions_restaurant_id_kind_performed_at_idx"
    ON "stock_transactions"("restaurant_id", "kind", "performed_at" DESC);

-- ── 5. purchase_order_items: tenant + composite FK (BE-INV-02) ─────────
ALTER TABLE "purchase_order_items" ADD COLUMN IF NOT EXISTS "restaurant_id" TEXT;

UPDATE "purchase_order_items" AS poi
SET "restaurant_id" = po."restaurant_id"
FROM "purchase_orders" po
WHERE po."id" = poi."purchase_order_id" AND poi."restaurant_id" IS NULL;

-- A line that names another tenant's item (CAT-07) can't satisfy the new
-- key: report it, then drop it (its stock was never this tenant's).
INSERT INTO "_inventory_backfill_report" ("restaurant_id", "menu_item_id", "inventory_item_id", "issue")
SELECT poi."restaurant_id", poi."purchase_order_id", poi."inventory_item_id", 'po_line_foreign_item_deleted'
FROM "purchase_order_items" poi
WHERE NOT EXISTS (SELECT 1 FROM "inventory_items" i
                  WHERE i."id" = poi."inventory_item_id" AND i."restaurant_id" = poi."restaurant_id");
DELETE FROM "purchase_order_items" poi
WHERE NOT EXISTS (SELECT 1 FROM "inventory_items" i
                  WHERE i."id" = poi."inventory_item_id" AND i."restaurant_id" = poi."restaurant_id");

ALTER TABLE "purchase_order_items" ALTER COLUMN "restaurant_id" SET NOT NULL;

ALTER TABLE "purchase_order_items" DROP CONSTRAINT IF EXISTS "purchase_order_items_inventory_item_id_fkey";
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_items_restaurant_id_inventory_item_id_fkey') THEN
        ALTER TABLE "purchase_order_items"
            ADD CONSTRAINT "purchase_order_items_restaurant_id_inventory_item_id_fkey"
            FOREIGN KEY ("restaurant_id", "inventory_item_id")
            REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
-- A line's tenant is its PO's tenant (composite key).
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_restaurant_id_id_key') THEN
        ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_restaurant_id_id_key" UNIQUE ("restaurant_id", "id");
    END IF;
END $$;
ALTER TABLE "purchase_order_items" DROP CONSTRAINT IF EXISTS "purchase_order_items_purchase_order_id_fkey";
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_items_restaurant_id_purchase_order_id_fkey') THEN
        ALTER TABLE "purchase_order_items"
            ADD CONSTRAINT "purchase_order_items_restaurant_id_purchase_order_id_fkey"
            FOREIGN KEY ("restaurant_id", "purchase_order_id")
            REFERENCES "purchase_orders"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS "purchase_order_items_restaurant_id_inventory_item_id_idx"
    ON "purchase_order_items"("restaurant_id", "inventory_item_id");

-- The unit a PO line was ordered in, fixed at creation: a later change of the
-- item's display unit must not change what the line means (5 kg stays 5 kg).
ALTER TABLE "purchase_order_items"
    ADD COLUMN IF NOT EXISTS "unit" TEXT,
    ADD COLUMN IF NOT EXISTS "factor_base" DECIMAL(14,6);
UPDATE "purchase_order_items" AS poi
SET "unit" = i."display_unit",
    "factor_base" = coalesce(pg_temp.inv_factor(i."display_unit"), 1)
FROM "inventory_items" i
WHERE i."id" = poi."inventory_item_id" AND i."restaurant_id" = poi."restaurant_id"
  AND poi."factor_base" IS NULL;

-- One row per receive (BE-INV-01): the client's idempotency key, unique per
-- tenant, and a hash of the lines so a reused key with another body is a 409.
CREATE TABLE IF NOT EXISTS "purchase_receipts" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "received_by" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "purchase_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_receipts_restaurant_id_purchase_order_id_fkey"
        FOREIGN KEY ("restaurant_id", "purchase_order_id")
        REFERENCES "purchase_orders"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_restaurant_id_idempotency_key_key"
    ON "purchase_receipts"("restaurant_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchase_receipts_restaurant_id_purchase_order_id_idx"
    ON "purchase_receipts"("restaurant_id", "purchase_order_id");
