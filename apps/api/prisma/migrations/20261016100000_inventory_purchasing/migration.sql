-- Inventory phase C: suppliers, purchase orders with receiving tolerance and
-- receipts, per-business PO numbers, prep production batches
-- (inventory-brief §5.7, §5.8, §6.7, §6.8, BE-INV-14..18, -24, -31; PRD 09
-- BE-21).
--
-- Hand-authored (the dev DB has drift; never `migrate dev`). Additive and
-- re-runnable: every step is guarded, so `prisma db execute` can apply it
-- again after an edit.
--
--  1. suppliers (BE-21): one row per supplier, unique per business by a
--     normalised name key.
--  2. purchase_orders: supplier_id becomes a nullable composite FK to
--     suppliers; legacy free-text supplier strings are deduplicated by
--     normalised name into supplier rows and repointed; 'auto-reorder'
--     becomes supplier_id NULL + source = 'auto_reorder' (Q22). A per-business
--     number (BE-INV-31), an idempotency key for create (INV-FR-23), sent /
--     cancelled stamps.
--  3. purchase_order_items: base quantities, received in base, close state
--     (BE-INV-14).
--  4. purchase_receipts gain a note and who received; purchase_receipt_lines
--     record each line of each receive with its verdict.
--  5. auto_reorder_rules.supplier_id (BE-INV-17, INV-FR-31).
--  6. production_batches (§6.8).

-- ── 1. Suppliers ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "suppliers" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "contact_person" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "payment_terms" TEXT,
    "tax_id" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "suppliers_status_check" CHECK ("status" IN ('active', 'inactive')),
    CONSTRAINT "suppliers_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
        REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_restaurant_id_id_key"
    ON "suppliers"("restaurant_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_restaurant_id_name_key_key"
    ON "suppliers"("restaurant_id", "name_key");
CREATE INDEX IF NOT EXISTS "suppliers_restaurant_id_status_idx"
    ON "suppliers"("restaurant_id", "status");

-- ── 2. Purchase orders ─────────────────────────────────────────────────
ALTER TABLE "purchase_orders"
    ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'manual',
    ADD COLUMN IF NOT EXISTS "number" INTEGER,
    ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT,
    ADD COLUMN IF NOT EXISTS "request_hash" TEXT,
    ADD COLUMN IF NOT EXISTS "sent_at" TIMESTAMPTZ(3),
    ADD COLUMN IF NOT EXISTS "sent_by" TEXT,
    ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ(3),
    ADD COLUMN IF NOT EXISTS "cancelled_by" TEXT;
ALTER TABLE "purchase_orders" ALTER COLUMN "supplier_id" DROP NOT NULL;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_source_check') THEN
        ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_source_check"
            CHECK ("source" IN ('manual', 'auto_reorder'));
    END IF;
END $$;

-- Q22: the magic supplier string is a source flag, not a supplier.
UPDATE "purchase_orders"
   SET "source" = 'auto_reorder', "supplier_id" = NULL
 WHERE "supplier_id" = 'auto-reorder';

-- Legacy supplier strings that aren't supplier ids yet: one supplier per
-- tenant and normalised name (trimmed, whitespace collapsed, case-folded),
-- named by the first-seen original spelling.
INSERT INTO "suppliers" ("id", "restaurant_id", "name", "name_key", "created_by", "created_at", "updated_at")
SELECT gen_random_uuid()::text, g."restaurant_id", left(g."name", 100), g."name_key",
       'migration', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (
    SELECT DISTINCT ON (po."restaurant_id", lower(regexp_replace(btrim(po."supplier_id"), '\s+', ' ', 'g')))
           po."restaurant_id",
           regexp_replace(btrim(po."supplier_id"), '\s+', ' ', 'g') AS "name",
           lower(regexp_replace(btrim(po."supplier_id"), '\s+', ' ', 'g')) AS "name_key"
    FROM "purchase_orders" po
    WHERE po."supplier_id" IS NOT NULL
      AND btrim(po."supplier_id") <> ''
      AND NOT EXISTS (SELECT 1 FROM "suppliers" s
                      WHERE s."id" = po."supplier_id" AND s."restaurant_id" = po."restaurant_id")
    ORDER BY po."restaurant_id", lower(regexp_replace(btrim(po."supplier_id"), '\s+', ' ', 'g')), po."created_at", po."id"
) g
ON CONFLICT ("restaurant_id", "name_key") DO NOTHING;

UPDATE "purchase_orders" po
   SET "supplier_id" = s."id"
  FROM "suppliers" s
 WHERE s."restaurant_id" = po."restaurant_id"
   AND po."supplier_id" IS NOT NULL
   AND po."supplier_id" <> s."id"
   AND s."name_key" = lower(regexp_replace(btrim(po."supplier_id"), '\s+', ' ', 'g'))
   AND NOT EXISTS (SELECT 1 FROM "suppliers" x
                   WHERE x."id" = po."supplier_id" AND x."restaurant_id" = po."restaurant_id");
UPDATE "purchase_orders" SET "supplier_id" = NULL
 WHERE "supplier_id" IS NOT NULL AND btrim("supplier_id") = '';

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_restaurant_id_supplier_id_fkey') THEN
        ALTER TABLE "purchase_orders"
            ADD CONSTRAINT "purchase_orders_restaurant_id_supplier_id_fkey"
            FOREIGN KEY ("restaurant_id", "supplier_id")
            REFERENCES "suppliers"("restaurant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS "purchase_orders_restaurant_id_supplier_id_idx"
    ON "purchase_orders"("restaurant_id", "supplier_id");

-- Per-business numbers (BE-INV-31). Old POs keep their printed number;
-- new ones read PO-0001, PO-0002… so the number is unique per business.
UPDATE "purchase_orders" po
   SET "number" = n."rn"
  FROM (SELECT "id", row_number() OVER (PARTITION BY "restaurant_id" ORDER BY "created_at", "id") AS "rn"
          FROM "purchase_orders") n
 WHERE n."id" = po."id" AND po."number" IS NULL;
ALTER TABLE "purchase_orders" ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_restaurant_id_number_key"
    ON "purchase_orders"("restaurant_id", "number");
DROP INDEX IF EXISTS "purchase_orders_order_number_key";
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_restaurant_id_order_number_key"
    ON "purchase_orders"("restaurant_id", "order_number");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_restaurant_id_idempotency_key_key"
    ON "purchase_orders"("restaurant_id", "idempotency_key");
UPDATE "purchase_orders" SET "sent_at" = "updated_at"
 WHERE "sent_at" IS NULL AND "status" IN ('sent', 'partially_received', 'received');

-- ── 3. Purchase order lines ────────────────────────────────────────────
ALTER TABLE "purchase_order_items"
    ADD COLUMN IF NOT EXISTS "qty_base" DECIMAL(14,3),
    ADD COLUMN IF NOT EXISTS "received_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(3),
    ADD COLUMN IF NOT EXISTS "closed_short" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "close_reason" TEXT,
    ADD COLUMN IF NOT EXISTS "close_note" TEXT,
    ADD COLUMN IF NOT EXISTS "sort_order" INTEGER NOT NULL DEFAULT 0;
UPDATE "purchase_order_items"
   SET "qty_base" = round("quantity" * coalesce("factor_base", 1), 3),
       "received_base" = round("received_quantity" * coalesce("factor_base", 1), 3)
 WHERE "qty_base" IS NULL;
ALTER TABLE "purchase_order_items" ALTER COLUMN "qty_base" SET NOT NULL;
-- A line already received in full (the old exact rule) is closed.
UPDATE "purchase_order_items" poi
   SET "closed_at" = po."updated_at"
  FROM "purchase_orders" po
 WHERE po."id" = poi."purchase_order_id" AND poi."closed_at" IS NULL
   AND poi."received_quantity" >= poi."quantity";
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_order_items_restaurant_id_id_key') THEN
        ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_restaurant_id_id_key" UNIQUE ("restaurant_id", "id");
    END IF;
END $$;

-- ── 4. Receipts ────────────────────────────────────────────────────────
ALTER TABLE "purchase_receipts"
    ADD COLUMN IF NOT EXISTS "received_by_name" TEXT,
    ADD COLUMN IF NOT EXISTS "note" TEXT;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_receipts_restaurant_id_id_key') THEN
        ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_restaurant_id_id_key" UNIQUE ("restaurant_id", "id");
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS "purchase_receipt_lines" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "purchase_order_item_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL,
    "unit_cost" DECIMAL(14,2) NOT NULL,
    "unit_cost_base" DECIMAL(14,6) NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "received_total_base" DECIMAL(14,3) NOT NULL,
    "variance_pct" DECIMAL(7,2) NOT NULL,
    "verdict" TEXT NOT NULL,
    "reason_code" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "purchase_receipt_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_receipt_lines_qty_check" CHECK ("qty" >= 0 AND "qty_base" >= 0),
    CONSTRAINT "purchase_receipt_lines_verdict_check"
        CHECK ("verdict" IN ('within', 'short_open', 'short_closed', 'over')),
    CONSTRAINT "purchase_receipt_lines_receipt_fkey" FOREIGN KEY ("restaurant_id", "receipt_id")
        REFERENCES "purchase_receipts"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "purchase_receipt_lines_po_item_fkey" FOREIGN KEY ("restaurant_id", "purchase_order_item_id")
        REFERENCES "purchase_order_items"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "purchase_receipt_lines_inventory_item_fkey" FOREIGN KEY ("restaurant_id", "inventory_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "purchase_receipt_lines_restaurant_id_receipt_id_idx"
    ON "purchase_receipt_lines"("restaurant_id", "receipt_id");
CREATE INDEX IF NOT EXISTS "purchase_receipt_lines_restaurant_id_po_item_idx"
    ON "purchase_receipt_lines"("restaurant_id", "purchase_order_item_id");

-- ── 5. Auto-reorder rules: a default supplier ──────────────────────────
ALTER TABLE "auto_reorder_rules" ADD COLUMN IF NOT EXISTS "supplier_id" TEXT;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auto_reorder_rules_restaurant_id_supplier_id_fkey') THEN
        ALTER TABLE "auto_reorder_rules"
            ADD CONSTRAINT "auto_reorder_rules_restaurant_id_supplier_id_fkey"
            FOREIGN KEY ("restaurant_id", "supplier_id")
            REFERENCES "suppliers"("restaurant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- ── 6. Prep production ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "production_batches" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "prep_item_id" TEXT NOT NULL,
    "recipe_id" TEXT NOT NULL,
    "recipe_version" INTEGER NOT NULL,
    "batches" DECIMAL(8,3) NOT NULL,
    "planned_yield_base" DECIMAL(14,3) NOT NULL,
    "actual_yield_base" DECIMAL(14,3) NOT NULL,
    "yield_variance_pct" DECIMAL(7,2) NOT NULL,
    "ingredients_value" DECIMAL(14,2) NOT NULL,
    "unit_cost_base" DECIMAL(14,6) NOT NULL,
    "note" TEXT,
    "produced_by_id" TEXT,
    "produced_by" TEXT NOT NULL,
    "produced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    CONSTRAINT "production_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "production_batches_qty_check"
        CHECK ("batches" > 0 AND "planned_yield_base" > 0 AND "actual_yield_base" > 0),
    CONSTRAINT "production_batches_prep_item_fkey" FOREIGN KEY ("restaurant_id", "prep_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "production_batches_restaurant_id_idempotency_key_key"
    ON "production_batches"("restaurant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "production_batches_restaurant_id_prep_item_id_produced_at_idx"
    ON "production_batches"("restaurant_id", "prep_item_id", "produced_at" DESC);
