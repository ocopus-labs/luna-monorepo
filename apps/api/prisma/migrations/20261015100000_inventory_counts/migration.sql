-- Inventory phase B: stock counts, tolerance and variance (inventory-brief
-- §6.5, §9, BE-INV-13, -19, -23).
--
-- Hand-authored (the dev DB has drift; never `migrate dev`). Additive and
-- re-runnable: every step is guarded, so `prisma db execute` can apply it
-- again after an edit.
--
--  1. stock_counts and stock_count_lines, with composite foreign keys to the
--     tenant's own rows (a line can't name another business's item).
--  2. refunds.restock: the stock a refund returns, posted when it completes.
--  3. inventory_items.expiry_date becomes a calendar date in the business's
--     own time zone (BE-INV-23), converted from the old instant.

-- ── 1. Counts ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "stock_counts" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "blind" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'counting',
    "notes" TEXT,
    "started_by_id" TEXT,
    "started_by" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_by_id" TEXT,
    "submitted_by" TEXT,
    "submitted_at" TIMESTAMPTZ(3),
    "posted_by_id" TEXT,
    "posted_by" TEXT,
    "posted_at" TIMESTAMPTZ(3),
    "cancelled_by_id" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "idempotency_key" TEXT,
    "post_key" TEXT,
    "variance_value" DECIMAL(14,2),
    "outside_count" INTEGER,
    "owner_notified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_counts_type_check" CHECK ("type" IN ('full', 'cycle', 'spot')),
    CONSTRAINT "stock_counts_status_check"
        CHECK ("status" IN ('counting', 'submitted', 'posted', 'cancelled')),
    CONSTRAINT "stock_counts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
        REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_restaurant_id_id_key"
    ON "stock_counts"("restaurant_id", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_restaurant_id_number_key"
    ON "stock_counts"("restaurant_id", "number");
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_restaurant_id_idempotency_key_key"
    ON "stock_counts"("restaurant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "stock_counts_restaurant_id_status_started_at_idx"
    ON "stock_counts"("restaurant_id", "status", "started_at" DESC);

CREATE TABLE IF NOT EXISTS "stock_count_lines" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "count_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "counted_base" DECIMAL(14,3),
    "counted_entry" JSONB,
    "counted_by_id" TEXT,
    "counted_by" TEXT,
    "counted_at" TIMESTAMPTZ(3),
    "expected_base" DECIMAL(14,3),
    "usage_base" DECIMAL(14,3),
    "band_base" DECIMAL(14,3),
    "tolerance_pct" DECIMAL(5,2),
    "variance_base" DECIMAL(14,3),
    "unit_cost_base" DECIMAL(14,6),
    "variance_value" DECIMAL(14,2),
    "within_tolerance" BOOLEAN,
    "reason_code" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_lines_counted_check"
        CHECK ("counted_base" IS NULL OR "counted_base" >= 0),
    CONSTRAINT "stock_count_lines_restaurant_id_count_id_fkey" FOREIGN KEY ("restaurant_id", "count_id")
        REFERENCES "stock_counts"("restaurant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "stock_count_lines_restaurant_id_inventory_item_id_fkey" FOREIGN KEY ("restaurant_id", "inventory_item_id")
        REFERENCES "inventory_items"("restaurant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "stock_count_lines_count_id_inventory_item_id_key"
    ON "stock_count_lines"("count_id", "inventory_item_id");
CREATE INDEX IF NOT EXISTS "stock_count_lines_restaurant_id_inventory_item_id_idx"
    ON "stock_count_lines"("restaurant_id", "inventory_item_id");

-- ── 2. Refund restock (BE-INV-19) ──────────────────────────────────────
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "restock" JSONB;

-- ── 3. Expiry as a business-day date (BE-INV-23) ───────────────────────
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'inventory_items' AND column_name = 'expiry_date'
          AND data_type <> 'date'
    ) THEN
        ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "expiry_on" DATE;
        UPDATE "inventory_items" i
           SET "expiry_on" = (i."expiry_date" AT TIME ZONE
                 CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = r."timezone")
                      THEN r."timezone" ELSE 'UTC' END)::date
          FROM "restaurants" r
         WHERE r."id" = i."restaurant_id" AND i."expiry_date" IS NOT NULL;
        ALTER TABLE "inventory_items" DROP COLUMN "expiry_date";
        ALTER TABLE "inventory_items" RENAME COLUMN "expiry_on" TO "expiry_date";
    END IF;
END $$;
