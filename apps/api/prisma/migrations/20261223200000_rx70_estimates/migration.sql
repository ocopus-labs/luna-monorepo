-- RX-70 (retail-erp-plan §6 M2b, §9 K4): estimates / quotations.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the new models,
-- plus CHECKs and SQL-only foreign keys Prisma doesn't model here (all in
-- schema-drift-allowlist.sql).
--
-- 1. Three NEW tables, keyed by business_id:
--      estimates          the estimates: own number series, validity date,
--                         customer id or a sealed walk-in name, sealed notes,
--                         the server-priced lines and totals, the order it
--                         became, the public link's token hash
--      estimate_counters  the last estimate number per business and FY (its
--                         own series; never invoice_counters)
--      estimate_settings  Settings › Estimates (validity days, prefix, STAFF
--                         may create); business terms only
--    FKs: business_id → businesses (CASCADE, as every tenant table);
--    (business_id, customer_id) → customers (RESTRICT: a customer is erased
--    by anonymising, never deleted); converted_order_id → orders (SET NULL).
-- 2. CHECKs: stored statuses (@ocopus/domain estimates.ts; `expired` is
--    worked out on read, never stored), the validity window, the settings'
--    ranges and prefix shape, a converted estimate names its order, a
--    customer and a walk-in name never both.
--
-- Nothing on an existing table changes. Additive; rollback =
-- DROP TABLE "estimates", "estimate_counters", "estimate_settings".
-- Not applied to staging/prod by this PR.
-- CreateTable
CREATE TABLE "estimates" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "financial_year" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "customer_id" TEXT,
    "walk_in_name" TEXT,
    "issued_on" DATE NOT NULL,
    "valid_until" DATE NOT NULL,
    "notes" TEXT,
    "lines" JSONB NOT NULL,
    "discount" JSONB,
    "pricing" JSONB NOT NULL,
    "currency" TEXT NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "tax_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "created_by" TEXT NOT NULL,
    "updated_by" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "accepted_at" TIMESTAMPTZ(3),
    "declined_at" TIMESTAMPTZ(3),
    "converted_at" TIMESTAMPTZ(3),
    "converted_by" TEXT,
    "converted_order_id" TEXT,
    "share_token_hash" TEXT,
    "share_expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "estimates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "estimate_counters" (
    "business_id" TEXT NOT NULL,
    "financial_year" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "estimate_counters_pkey" PRIMARY KEY ("business_id","financial_year")
);

-- CreateTable
CREATE TABLE "estimate_settings" (
    "business_id" TEXT NOT NULL,
    "validity_days" INTEGER NOT NULL DEFAULT 15,
    "prefix" TEXT NOT NULL DEFAULT 'EST',
    "staff_can_create" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "estimate_settings_pkey" PRIMARY KEY ("business_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "estimates_converted_order_id_key" ON "estimates"("converted_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "estimates_share_token_hash_key" ON "estimates"("share_token_hash");

-- CreateIndex
CREATE INDEX "estimates_business_id_created_at_idx" ON "estimates"("business_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "estimates_business_id_status_valid_until_idx" ON "estimates"("business_id", "status", "valid_until");

-- CreateIndex
CREATE INDEX "estimates_business_id_customer_id_idx" ON "estimates"("business_id", "customer_id");

-- CreateIndex
CREATE INDEX "estimates_business_id_created_by_idx" ON "estimates"("business_id", "created_by");

-- CreateIndex
CREATE UNIQUE INDEX "estimates_business_id_number_key" ON "estimates"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "estimates_business_id_id_key" ON "estimates"("business_id", "id");


-- CHECKs (domain: estimates.ts).
ALTER TABLE "estimates"
  ADD CONSTRAINT "estimates_status_check" CHECK (
    "status" IN ('draft', 'sent', 'accepted', 'declined', 'converted')),
  ADD CONSTRAINT "estimates_validity_check" CHECK (
    "valid_until" >= "issued_on" AND "valid_until" <= "issued_on" + 366),
  -- Only a converted estimate names an order; a converted one keeps its
  -- time even if the order row were ever removed (SET NULL).
  ADD CONSTRAINT "estimates_converted_check" CHECK (
    ("converted_order_id" IS NULL OR "status" = 'converted')
    AND ("status" <> 'converted' OR "converted_at" IS NOT NULL)),
  ADD CONSTRAINT "estimates_party_check" CHECK (
    NOT ("customer_id" IS NOT NULL AND "walk_in_name" IS NOT NULL)),
  ADD CONSTRAINT "estimates_totals_check" CHECK (
    "subtotal" >= 0 AND "discount_total" >= 0 AND "tax_total" >= 0 AND "total" >= 0);

ALTER TABLE "estimate_counters"
  ADD CONSTRAINT "estimate_counters_last_number_check" CHECK ("last_number" >= 0);

ALTER TABLE "estimate_settings"
  ADD CONSTRAINT "estimate_settings_validity_days_check" CHECK ("validity_days" BETWEEN 1 AND 365),
  ADD CONSTRAINT "estimate_settings_prefix_check" CHECK ("prefix" ~ '^[A-Za-z1-9][A-Za-z0-9]{0,3}$');

-- SQL-only FKs (the models have no relation fields).
ALTER TABLE "estimates"
  ADD CONSTRAINT "estimates_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "estimates_customer_fkey"
  FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "estimates_converted_order_id_fkey"
  FOREIGN KEY ("converted_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "estimate_counters"
  ADD CONSTRAINT "estimate_counters_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "estimate_settings"
  ADD CONSTRAINT "estimate_settings_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
