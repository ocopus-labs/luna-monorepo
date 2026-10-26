-- RX-05 purchase bills + ITC (retail-erp-plan §6 lane A): a supplier's tax
-- invoice entered against goods receipts. One bill covers one or more GRNs of
-- its supplier (and part of a GRN); each line bills a receipt line (goods) or
-- one receipt's freight and other charges. The 3-way match (PO price ↔ GRN
-- quantity ↔ bill) decides `posted` or `held`; posting moves the price
-- variance into stock value (goods still on hand, new stock ledger kind
-- `revalue`) or to the variance account, and enqueues the accounting outbox
-- row (doc type `purchase_bill`, RX-01). Hand-authored (dev DB drift: never
-- `prisma migrate dev`); the table statements are what `prisma7 migrate diff`
-- generates for the models, plus SQL-only CHECKs and one partial unique index.
--
-- 1. Two NEW tables (empty): purchase_bills, purchase_bill_lines. Their FKs
--    to suppliers / purchase_receipts / purchase_receipt_lines take SHARE ROW
--    EXCLUSIVE on those tables only while the empty tables are validated.
-- 2. purchase_receipt_lines gains billed_qty (DEFAULT 0) and a UNIQUE
--    (business_id, id) the bill lines' composite FK needs (id is already the
--    primary key, so it holds for every existing row; the build scans a table
--    of tens to hundreds of rows a business). purchase_receipts gains
--    charges_bill_id (nullable, composite FK to the bill, indexed). Both ADD
--    COLUMNs are catalog-only.
-- 3. stock_transactions_kind_check is widened with `revalue` (drop + add NOT
--    VALID in one short transaction, then VALIDATE under SHARE UPDATE
--    EXCLUSIVE, reads and writes continue): a superset, so every row passes.
--
-- Additive. Rollback = DROP TABLE purchase_bill_lines, purchase_bills; DROP
-- the two new columns and the unique index; restore the kind CHECK without
-- `revalue` (only once no row uses it). Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "purchase_receipt_lines" ADD COLUMN     "billed_qty" DECIMAL(14,3) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "purchase_receipts" ADD COLUMN     "charges_bill_id" TEXT;

-- CreateTable
CREATE TABLE "purchase_bills" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "supplier_invoice_no" TEXT NOT NULL,
    "supplier_invoice_key" TEXT NOT NULL,
    "supplier_invoice_date" DATE NOT NULL,
    "financial_year" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "credit_days" INTEGER NOT NULL DEFAULT 0,
    "supplier_gstin" TEXT,
    "supplier_state_code" TEXT,
    "place_of_supply" TEXT,
    "supply_type" TEXT,
    "status" TEXT NOT NULL DEFAULT 'held',
    "match_status" TEXT NOT NULL,
    "taxable_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "round_off" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_blocked" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "grn_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "variance_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "revalued_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "variance_account_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "posted_at" TIMESTAMPTZ(3),
    "posted_by" TEXT,
    "released_by" TEXT,
    "release_note" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" TEXT,
    "cancel_reason" TEXT,

    CONSTRAINT "purchase_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_bill_lines" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "receipt_line_id" TEXT,
    "inventory_item_id" TEXT,
    "description" TEXT NOT NULL,
    "hsn_code" TEXT,
    "unit" TEXT,
    "qty" DECIMAL(14,3) NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "taxable_value" DECIMAL(14,2) NOT NULL,
    "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_eligible" BOOLEAN NOT NULL DEFAULT true,
    "itc_block_reason" TEXT,
    "ref_unit_price" DECIMAL(14,4) NOT NULL,
    "grn_unit_cost" DECIMAL(14,4),
    "matched_qty" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "matched_qty_base" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "grn_value" DECIMAL(14,2) NOT NULL,
    "match_status" TEXT NOT NULL,
    "variance_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "revalued_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "variance_account_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,

    CONSTRAINT "purchase_bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_bills_business_id_supplier_invoice_date_idx" ON "purchase_bills"("business_id", "supplier_invoice_date" DESC);

-- CreateIndex
CREATE INDEX "purchase_bills_business_id_supplier_id_idx" ON "purchase_bills"("business_id", "supplier_id");

-- CreateIndex
CREATE INDEX "purchase_bills_business_id_status_idx" ON "purchase_bills"("business_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_bills_business_id_id_key" ON "purchase_bills"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_bills_business_id_number_key" ON "purchase_bills"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_bills_business_id_idempotency_key_key" ON "purchase_bills"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "purchase_bill_lines_business_id_bill_id_idx" ON "purchase_bill_lines"("business_id", "bill_id");

-- CreateIndex
CREATE INDEX "purchase_bill_lines_business_id_receipt_id_idx" ON "purchase_bill_lines"("business_id", "receipt_id");

-- CreateIndex
CREATE INDEX "purchase_bill_lines_business_id_receipt_line_id_idx" ON "purchase_bill_lines"("business_id", "receipt_line_id");

-- CreateIndex
CREATE INDEX "purchase_receipts_business_id_charges_bill_id_idx" ON "purchase_receipts"("business_id", "charges_bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_receipt_lines_business_id_id_key" ON "purchase_receipt_lines"("business_id", "id");

-- AddForeignKey
ALTER TABLE "purchase_bills" ADD CONSTRAINT "purchase_bills_business_id_supplier_id_fkey" FOREIGN KEY ("business_id", "supplier_id") REFERENCES "suppliers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey (the column is new and NULL everywhere: validation is instant)
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_business_id_charges_bill_id_fkey" FOREIGN KEY ("business_id", "charges_bill_id") REFERENCES "purchase_bills"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_business_id_bill_id_fkey" FOREIGN KEY ("business_id", "bill_id") REFERENCES "purchase_bills"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_business_id_receipt_id_fkey" FOREIGN KEY ("business_id", "receipt_id") REFERENCES "purchase_receipts"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_bill_lines" ADD CONSTRAINT "purchase_bill_lines_business_id_receipt_line_id_fkey" FOREIGN KEY ("business_id", "receipt_line_id") REFERENCES "purchase_receipt_lines"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- SQL-only CHECKs (the service computes and validates first; these hold the line).
ALTER TABLE "purchase_bills"
  ADD CONSTRAINT "purchase_bills_status_check"
    CHECK ("status" IN ('held', 'posted', 'cancelled')),
  ADD CONSTRAINT "purchase_bills_match_status_check"
    CHECK ("match_status" IN ('matched', 'mismatch')),
  ADD CONSTRAINT "purchase_bills_supply_type_check"
    CHECK ("supply_type" IS NULL OR "supply_type" IN ('intra', 'inter')),
  ADD CONSTRAINT "purchase_bills_number_check"
    CHECK ("number" > 0 AND "credit_days" >= 0 AND "due_date" >= "supplier_invoice_date"),
  -- What is owed the supplier is the taxable value plus the heads plus the
  -- round-off, to the paisa.
  ADD CONSTRAINT "purchase_bills_total_check"
    CHECK ("taxable_amount" >= 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0 AND "round_off" BETWEEN -1 AND 1
           AND "total_amount" = "taxable_amount" + "cgst_amount" + "sgst_amount"
                                + "igst_amount" + "round_off"),
  -- Claimable input tax plus blocked tax is exactly the tax on the bill.
  ADD CONSTRAINT "purchase_bills_itc_check"
    CHECK ("itc_cgst" >= 0 AND "itc_sgst" >= 0 AND "itc_igst" >= 0 AND "itc_blocked" >= 0
           AND "itc_cgst" <= "cgst_amount" AND "itc_sgst" <= "sgst_amount"
           AND "itc_igst" <= "igst_amount"
           AND "itc_cgst" + "itc_sgst" + "itc_igst" + "itc_blocked"
               = "cgst_amount" + "sgst_amount" + "igst_amount"),
  -- The variance is the bill less the receipt value; a posted bill splits it
  -- exactly between stock and the variance account; an unposted one splits nothing.
  ADD CONSTRAINT "purchase_bills_variance_check"
    CHECK ("grn_value" >= 0 AND "variance_amount" = "taxable_amount" - "grn_value"
           AND (("status" = 'posted' AND "posted_at" IS NOT NULL
                 AND "revalued_amount" + "variance_account_amount" = "variance_amount")
             OR ("status" <> 'posted' AND "revalued_amount" = 0
                 AND "variance_account_amount" = 0)));

ALTER TABLE "purchase_bill_lines"
  ADD CONSTRAINT "purchase_bill_lines_kind_check"
    CHECK (("kind" = 'goods' AND "receipt_line_id" IS NOT NULL)
        OR ("kind" = 'charges' AND "receipt_line_id" IS NULL)),
  ADD CONSTRAINT "purchase_bill_lines_match_status_check"
    CHECK ("match_status" IN ('matched', 'qty_over', 'price_over', 'price_under', 'qty_and_price')),
  ADD CONSTRAINT "purchase_bill_lines_amounts_check"
    CHECK ("qty" > 0 AND "qty_base" >= 0 AND "unit_price" >= 0 AND "taxable_value" >= 0
           AND "gst_rate" BETWEEN 0 AND 100 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0 AND "ref_unit_price" >= 0 AND "matched_qty" >= 0 AND "matched_qty_base" >= 0
           AND "grn_value" >= 0 AND ("grn_unit_cost" IS NULL OR "grn_unit_cost" >= 0)
           AND "variance_amount" = "taxable_value" - "grn_value"),
  -- A reason exactly when the line's input tax is not claimed.
  ADD CONSTRAINT "purchase_bill_lines_itc_check"
    CHECK (("itc_eligible" AND "itc_block_reason" IS NULL)
        OR (NOT "itc_eligible" AND "itc_block_reason" IS NOT NULL));

ALTER TABLE "purchase_receipt_lines"
  ADD CONSTRAINT "purchase_receipt_lines_billed_check" CHECK ("billed_qty" >= 0) NOT VALID;
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_billed_check";

-- One supplier invoice number per supplier per financial year among held and
-- posted bills; a cancelled bill frees its number (SQL only: in
-- schema-drift-allowlist.sql).
CREATE UNIQUE INDEX "purchase_bills_supplier_invoice_key"
  ON "purchase_bills"("business_id", "supplier_id", "financial_year", "supplier_invoice_key")
  WHERE "status" <> 'cancelled';

-- Widen the stock ledger kinds with `revalue` (STOCK_MOVEMENT_KINDS).
BEGIN;
ALTER TABLE "stock_transactions" DROP CONSTRAINT IF EXISTS "stock_transactions_kind_check";
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_kind_check"
    CHECK ("kind" IN ('sale', 'sale_reversal', 'waste', 'receive', 'add', 'remove', 'adjust',
                      'count_variance', 'production_in', 'production_out', 'return_restock',
                      'transfer_out', 'transfer_in', 'purchase_return', 'revalue')) NOT VALID;
COMMIT;

ALTER TABLE "stock_transactions" VALIDATE CONSTRAINT "stock_transactions_kind_check";
