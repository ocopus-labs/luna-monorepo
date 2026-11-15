-- RX-51 (retail-erp-plan §6 M2 lane A): brand supplier master + central PO
-- at the warehouse with per-branch allocation → transfers.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table, column,
-- index and FK statements are what `prisma7 migrate diff` generates for the
-- models, plus SQL-only CHECKs (not in schema.prisma, so db:check-drift stays
-- clean).
--
-- - brand_suppliers: the brand's supplier master (franchise-scoped, not a
--   tenant table). bank_details is an `encryptField` envelope, registered in
--   ENCRYPTED_COLUMNS for key rotation. Cascades with its franchise.
-- - suppliers.brand_supplier_id / brand_version / brand_synced_at: an outlet
--   supplier linked to a brand supplier (one per outlet, UNIQUE); the FK is
--   ON DELETE SET NULL (a deleted brand row leaves the outlet supplier as an
--   outlet-only one, its payables untouched).
-- - purchase_order_allocations: warehouse PO line × branch quantity (base
--   unit). to_business_id is another tenant's id with no FK (as
--   auto_reorder_rules.source_business_id): re-checked by the transfer
--   partner rule on every write and run.
-- - purchase_order_transfers: the transfers created from an allocation, one
--   per branch per run, written in the transfer's own transaction.
-- - purchase_orders.allocation_lease_*: one "create transfers" run at a
--   time (a row lease, no session lock: PgBouncer-safe).
--
-- Every new column on an existing table is nullable (catalog-only ALTER, no
-- rewrite); the new tables are empty. CHECKs on the new tables are plain;
-- the suppliers CHECK is added NOT VALID then validated (every row is NULL).
--
-- Additive. Rollback = rollback.sql in this folder.
-- Not applied to staging/prod by this PR.

BEGIN;

SET LOCAL lock_timeout = '15s';

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "allocation_lease_key" TEXT,
ADD COLUMN     "allocation_lease_until" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN     "brand_supplier_id" TEXT,
ADD COLUMN     "brand_synced_at" TIMESTAMPTZ(3),
ADD COLUMN     "brand_version" INTEGER;

-- CreateTable
CREATE TABLE "purchase_order_allocations" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "purchase_order_item_id" TEXT NOT NULL,
    "to_business_id" TEXT NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL,
    "short_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "updated_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_order_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_transfers" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "to_business_id" TEXT NOT NULL,
    "transfer_id" TEXT NOT NULL,
    "run_key" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_order_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_suppliers" (
    "id" TEXT NOT NULL,
    "franchise_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "code" TEXT,
    "contact_person" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "city" TEXT,
    "pincode" TEXT,
    "state_code" TEXT,
    "pan" TEXT,
    "tax_id" TEXT,
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "payment_terms" TEXT,
    "credit_days" INTEGER,
    "bank_details" TEXT,
    "bank_account_last4" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brand_suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_order_allocations_business_id_purchase_order_id_idx" ON "purchase_order_allocations"("business_id", "purchase_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_allocations_business_id_purchase_order_item__key" ON "purchase_order_allocations"("business_id", "purchase_order_item_id", "to_business_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_transfers_transfer_id_key" ON "purchase_order_transfers"("transfer_id");

-- CreateIndex
CREATE INDEX "purchase_order_transfers_business_id_purchase_order_id_idx" ON "purchase_order_transfers"("business_id", "purchase_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_transfers_business_id_purchase_order_id_to_b_key" ON "purchase_order_transfers"("business_id", "purchase_order_id", "to_business_id", "run_key");

-- CreateIndex
CREATE INDEX "brand_suppliers_franchise_id_status_idx" ON "brand_suppliers"("franchise_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "brand_suppliers_franchise_id_name_key_key" ON "brand_suppliers"("franchise_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "brand_suppliers_franchise_id_code_key" ON "brand_suppliers"("franchise_id", "code");

-- CreateIndex
CREATE INDEX "suppliers_brand_supplier_id_idx" ON "suppliers"("brand_supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_business_id_brand_supplier_id_key" ON "suppliers"("business_id", "brand_supplier_id");

-- AddForeignKey
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_business_id_purchase_order_id_fkey" FOREIGN KEY ("business_id", "purchase_order_id") REFERENCES "purchase_orders"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_allocations" ADD CONSTRAINT "purchase_order_allocations_business_id_purchase_order_item_fkey" FOREIGN KEY ("business_id", "purchase_order_item_id") REFERENCES "purchase_order_items"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_transfers" ADD CONSTRAINT "purchase_order_transfers_business_id_purchase_order_id_fkey" FOREIGN KEY ("business_id", "purchase_order_id") REFERENCES "purchase_orders"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- F-6: `stock_transfers` is created by rx09 (20261221501000), which sorts
-- after this migration, so on a fresh database (staging, prod, CI) this FK
-- can't be added here: the unconditional statement aborted
-- `prisma migrate deploy`. It is added here only where the table already
-- exists (the dev databases applied the lanes out of order), and otherwise
-- by 20261228100000_fu2_po_transfers_fk once rx09 has run.
DO $$
BEGIN
  IF to_regclass('public.stock_transfers') IS NOT NULL THEN
    ALTER TABLE "purchase_order_transfers" ADD CONSTRAINT "purchase_order_transfers_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "stock_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_brand_supplier_id_fkey" FOREIGN KEY ("brand_supplier_id") REFERENCES "brand_suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_suppliers" ADD CONSTRAINT "brand_suppliers_franchise_id_fkey" FOREIGN KEY ("franchise_id") REFERENCES "franchises"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- SQL-only CHECKs (the services validate first; these hold the line).
ALTER TABLE "brand_suppliers"
  ADD CONSTRAINT "brand_suppliers_status_check"
    CHECK ("status" IN ('active', 'inactive')),
  ADD CONSTRAINT "brand_suppliers_version_check"
    CHECK ("version" >= 1),
  ADD CONSTRAINT "brand_suppliers_state_code_check"
    CHECK ("state_code" IS NULL OR "state_code" ~ '^[0-9]{2}$'),
  ADD CONSTRAINT "brand_suppliers_pan_check"
    CHECK ("pan" IS NULL OR "pan" ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  ADD CONSTRAINT "brand_suppliers_pincode_check"
    CHECK ("pincode" IS NULL OR "pincode" ~ '^[1-9][0-9]{5}$'),
  ADD CONSTRAINT "brand_suppliers_credit_days_check"
    CHECK ("credit_days" IS NULL OR "credit_days" BETWEEN 0 AND 365),
  ADD CONSTRAINT "brand_suppliers_code_check"
    CHECK ("code" IS NULL OR ("code" = upper("code") AND length("code") BETWEEN 1 AND 20)),
  ADD CONSTRAINT "brand_suppliers_bank_last4_check"
    CHECK (
      ("bank_details" IS NULL AND "bank_account_last4" IS NULL)
      OR ("bank_details" IS NOT NULL AND "bank_account_last4" IS NOT NULL
          AND "bank_account_last4" ~ '^[0-9]{4}$')
    );

ALTER TABLE "suppliers"
  -- Linked => a version. ON DELETE SET NULL leaves brand_version behind when
  -- a brand row is deleted: that supplier is simply unlinked, allowed.
  ADD CONSTRAINT "suppliers_brand_link_check"
    CHECK ("brand_supplier_id" IS NULL OR "brand_version" >= 1) NOT VALID;
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_brand_link_check";

ALTER TABLE "purchase_order_allocations"
  ADD CONSTRAINT "purchase_order_allocations_qty_check"
    CHECK ("qty_base" >= 0 AND "short_base" >= 0),
  ADD CONSTRAINT "purchase_order_allocations_branch_check"
    CHECK ("to_business_id" <> "business_id");

ALTER TABLE "purchase_order_transfers"
  ADD CONSTRAINT "purchase_order_transfers_branch_check"
    CHECK ("to_business_id" <> "business_id"),
  ADD CONSTRAINT "purchase_order_transfers_lines_check"
    CHECK (jsonb_typeof("lines") = 'array');

ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "purchase_orders_allocation_lease_check"
    CHECK (("allocation_lease_key" IS NULL) = ("allocation_lease_until" IS NULL)) NOT VALID;
ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_allocation_lease_check";

COMMIT;
