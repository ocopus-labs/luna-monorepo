-- Analytics phase C (analytics-brief §7.3, §9, BE-ANA-10): the sales rollup.
-- Hand-authored (the dev DB has drift; never `migrate dev` / `reset`). Not
-- applied to staging/prod by the PR that adds it.
--
-- Four new tables, nothing on the live tables changes. Every write path
-- tolerates these tables being absent (the in-transaction marker runs under
-- a SAVEPOINT), so the API can deploy before or after this migration. Until
-- a day has been computed the reports read it live, so correctness never
-- depends on the backfill; `scripts/rebuild-sales-daily.ts` fills history so
-- long ranges read the rollup (run it once per environment, resumable).

-- ── sales_daily: per business, business day, currency, order source ──────
CREATE TABLE IF NOT EXISTS "sales_daily" (
  "restaurant_id"       TEXT NOT NULL,
  "business_day"        DATE NOT NULL,
  "currency"            TEXT NOT NULL,
  "order_source"        TEXT NOT NULL,
  "invoice_count"       INTEGER NOT NULL DEFAULT 0,
  "invoice_value"       DECIMAL NOT NULL DEFAULT 0,
  "taxable_value"       DECIMAL NOT NULL DEFAULT 0,
  "tax"                 DECIMAL NOT NULL DEFAULT 0,
  "discount"            DECIMAL NOT NULL DEFAULT 0,
  "service_charge"      DECIMAL NOT NULL DEFAULT 0,
  "credit_note_count"   INTEGER NOT NULL DEFAULT 0,
  "credit_note_value"   DECIMAL NOT NULL DEFAULT 0,
  "credit_note_taxable" DECIMAL NOT NULL DEFAULT 0,
  "credit_note_tax"     DECIMAL NOT NULL DEFAULT 0,
  "orders_placed"       INTEGER NOT NULL DEFAULT 0,
  "orders_cancelled"    INTEGER NOT NULL DEFAULT 0,
  "computed_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_daily_pkey"
    PRIMARY KEY ("restaurant_id", "business_day", "currency", "order_source"),
  CONSTRAINT "sales_daily_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
    REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- ── sales_daily_items: item sales per business day ───────────────────────
CREATE TABLE IF NOT EXISTS "sales_daily_items" (
  "restaurant_id" TEXT NOT NULL,
  "business_day"  DATE NOT NULL,
  "currency"      TEXT NOT NULL,
  "item_key"      TEXT NOT NULL,
  "category_key"  TEXT NOT NULL,
  "menu_item_id"  TEXT,
  "last_name"     TEXT,
  "last_at"       TIMESTAMP(3) NOT NULL,
  "quantity"      DECIMAL NOT NULL DEFAULT 0,
  "item_value"    DECIMAL NOT NULL DEFAULT 0,
  CONSTRAINT "sales_daily_items_pkey"
    PRIMARY KEY ("restaurant_id", "business_day", "currency", "item_key", "category_key"),
  CONSTRAINT "sales_daily_items_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
    REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- ── sales_daily_days: which days the rollup holds ────────────────────────
-- `time_zone` is the business clock the day was computed on: after a
-- timezone change the stored days no longer match and are read live until
-- recomputed. `computed_at` is UTC; a day computed before it closed is never
-- read from the rollup.
CREATE TABLE IF NOT EXISTS "sales_daily_days" (
  "restaurant_id" TEXT NOT NULL,
  "business_day"  DATE NOT NULL,
  "time_zone"     TEXT NOT NULL DEFAULT 'UTC',
  "computed_at"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_daily_days_pkey" PRIMARY KEY ("restaurant_id", "business_day"),
  CONSTRAINT "sales_daily_days_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
    REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- A database that ran an early draft of this migration has the table
-- without the zone column; add it (no-op otherwise).
ALTER TABLE "sales_daily_days" ADD COLUMN IF NOT EXISTS "time_zone" TEXT NOT NULL DEFAULT 'UTC';

-- ── sales_daily_events: the rollup outbox (append-only) ──────────────────
CREATE TABLE IF NOT EXISTS "sales_daily_events" (
  "id"            BIGSERIAL NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "business_day"  DATE NOT NULL,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_daily_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_daily_events_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
    REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "sales_daily_events_restaurant_id_business_day_idx"
  ON "sales_daily_events"("restaurant_id", "business_day");
CREATE INDEX IF NOT EXISTS "sales_daily_events_created_at_idx"
  ON "sales_daily_events"("created_at");
