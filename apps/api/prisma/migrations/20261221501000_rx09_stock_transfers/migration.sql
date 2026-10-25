-- RX-09 stock transfers core, same GSTIN (retail-erp-plan §6 lane S; design in
-- retail-plan §2.4). Hand-authored (dev DB drift: never `prisma migrate dev`);
-- the table statements are what `prisma7 migrate diff` generates for the new
-- StockTransfer / StockTransferLine / StockTransferReceipt models, plus
-- SQL CHECKs (status, sides, non-negative quantities and values).
--
-- Three NEW, empty tables. Their FKs to `businesses` take a SHARE ROW
-- EXCLUSIVE lock on `businesses` only while each empty table is validated
-- (milliseconds). No existing table or row changes. The business FKs
-- RESTRICT: deleting one outlet must never remove the other's Rule 55
-- challan (a gap in its series). The challan numbers use
-- the existing `gst_note_counters` kind `delivery_challan` (RX-01).
--
-- Additive. Rollback = DROP TABLE "stock_transfer_receipts",
-- "stock_transfer_lines", "stock_transfers".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "to_business_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "created_in_business_id" TEXT NOT NULL,
    "create_key" TEXT NOT NULL,
    "create_hash" TEXT NOT NULL,
    "note" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "dispatch_key" TEXT,
    "dispatch_hash" TEXT,
    "dispatched_by" TEXT,
    "dispatched_by_name" TEXT,
    "dispatched_at" TIMESTAMP(3),
    "challan_number" TEXT,
    "challan_financial_year" TEXT,
    "challan_date" DATE,
    "gstin" TEXT,
    "value_sent" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_received" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_short" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_excess" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_damaged" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_rounding" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "receipt_count" INTEGER NOT NULL DEFAULT 0,
    "closed_at" TIMESTAMP(3),
    "closed_by" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by" TEXT,
    "cancel_reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_lines" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "transfer_id" TEXT NOT NULL,
    "line_no" INTEGER NOT NULL,
    "from_item_id" TEXT NOT NULL,
    "to_item_id" TEXT,
    "catalog_item_id" TEXT,
    "variant_id" TEXT,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hsn_code" TEXT,
    "base_unit" TEXT NOT NULL,
    "qty_requested_base" DECIMAL(14,3) NOT NULL,
    "qty_sent_base" DECIMAL(14,3),
    "unit_cost_base" DECIMAL(14,6),
    "value_sent" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "qty_received_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_damaged_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_short_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_excess_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "value_received" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_short" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_excess" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_damaged" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "value_rounding" DECIMAL(14,2) NOT NULL DEFAULT 0,

    CONSTRAINT "stock_transfer_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_receipts" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "transfer_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "closes" BOOLEAN NOT NULL DEFAULT false,
    "lines" JSONB NOT NULL,
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "received_by" TEXT NOT NULL,
    "received_by_name" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_transfer_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_transfers_business_id_status_created_at_idx" ON "stock_transfers"("business_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "stock_transfers_to_business_id_status_created_at_idx" ON "stock_transfers"("to_business_id", "status", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_created_in_business_id_create_key_key" ON "stock_transfers"("created_in_business_id", "create_key");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_business_id_challan_number_key" ON "stock_transfers"("business_id", "challan_number");

-- CreateIndex
CREATE INDEX "stock_transfer_lines_business_id_transfer_id_idx" ON "stock_transfer_lines"("business_id", "transfer_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_lines_transfer_id_line_no_key" ON "stock_transfer_lines"("transfer_id", "line_no");

-- CreateIndex
CREATE INDEX "stock_transfer_receipts_transfer_id_idx" ON "stock_transfer_receipts"("transfer_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_receipts_business_id_idempotency_key_key" ON "stock_transfer_receipts"("business_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_business_id_fkey" FOREIGN KEY ("to_business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_receipts" ADD CONSTRAINT "stock_transfer_receipts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_receipts" ADD CONSTRAINT "stock_transfer_receipts_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- SQL-only checks (Prisma cannot express them).
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_status_check"
    CHECK ("status" IN ('requested', 'approved', 'in_transit', 'partially_received', 'received', 'cancelled'));
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_sides_check"
    CHECK ("business_id" <> "to_business_id"
           AND "created_in_business_id" IN ("business_id", "to_business_id"));
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_values_check"
    CHECK ("value_sent" >= 0 AND "value_received" >= 0 AND "value_short" >= 0
           AND "value_excess" >= 0 AND "value_damaged" >= 0 AND "receipt_count" >= 0);
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_challan_check"
    CHECK (("challan_number" IS NULL) = ("dispatched_at" IS NULL));
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_qty_check"
    CHECK ("qty_requested_base" > 0 AND ("qty_sent_base" IS NULL OR "qty_sent_base" >= 0)
           AND "qty_received_base" >= 0 AND "qty_damaged_base" >= 0
           AND "qty_short_base" >= 0 AND "qty_excess_base" >= 0
           AND ("unit_cost_base" IS NULL OR "unit_cost_base" >= 0));
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_values_check"
    CHECK ("value_sent" >= 0 AND "value_received" >= 0 AND "value_short" >= 0
           AND "value_excess" >= 0 AND "value_damaged" >= 0);
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_base_unit_check"
    CHECK ("base_unit" IN ('g', 'ml', 'pc'));
