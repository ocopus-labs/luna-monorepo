-- RX-06 purchase returns / debit notes (retail-erp-plan §6 lane A): goods
-- sent back to the supplier, from a posted purchase bill (good goods from
-- stock, or the receipt's damaged pieces the bill charged for) or from stock
-- without a bill (reason + note). Each return is one debit note numbered from
-- the business's note series (`gst_note_counters` kind `debit_note`, per FY;
-- the series guard of RX-23 sees `purchase_returns.debit_note_number`). Goods
-- leave stock through the existing `purchase_return` ledger kind (RX-01; the
-- stock_transactions kind CHECK already allows it), and the accounting outbox
-- row (doc type `debit_note`, RX-01) is written in the same transaction.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the models, plus
-- SQL-only CHECKs.
--
-- 1. Two NEW tables (empty): purchase_returns, purchase_return_lines. Their
--    FKs take SHARE ROW EXCLUSIVE on suppliers / purchase_bills /
--    purchase_bill_lines / purchase_receipt_lines / inventory_items only
--    while the empty tables are validated.
-- 2. purchase_bill_lines gains seven returned_* columns (DEFAULT 0,
--    catalog-only) and a UNIQUE (business_id, id) the return lines'
--    composite FK needs (id is already the primary key, so every row passes;
--    the build scans a table of tens to hundreds of rows a business).
--    purchase_receipt_lines gains returned_damaged_qty (DEFAULT 0).
-- 3. CHECKs on the existing tables are added NOT VALID and then VALIDATEd
--    (SHARE UPDATE EXCLUSIVE: reads and writes continue). Every existing row
--    has the new columns at 0, so every row passes.
--
-- Additive. Rollback = DROP TABLE purchase_return_lines, purchase_returns;
-- DROP the new columns, CHECKs and the unique index. Not applied to
-- staging/prod by this PR.

-- AlterTable
ALTER TABLE "purchase_receipt_lines" ADD COLUMN     "returned_damaged_qty" DECIMAL(14,3) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "purchase_bill_lines" ADD COLUMN     "returned_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_damaged_qty" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_revalued" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_stock_qty" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "returned_taxable" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "purchase_returns" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bill_id" TEXT,
    "debit_note_number" TEXT NOT NULL,
    "debit_note_financial_year" TEXT NOT NULL,
    "debit_note_date" DATE NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,
    "supplier_gstin" TEXT,
    "supplier_state_code" TEXT,
    "place_of_supply" TEXT,
    "supply_type" TEXT,
    "against_invoice_no" TEXT,
    "against_invoice_date" DATE,
    "taxable_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_reversal_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_reversal_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_reversal_igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "stock_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "revaluation_reversed" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "variance_account_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_return_lines" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "return_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL,
    "bill_line_id" TEXT,
    "receipt_line_id" TEXT,
    "inventory_item_id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "hsn_code" TEXT,
    "unit" TEXT,
    "qty" DECIMAL(14,3) NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "taxable_value" DECIMAL(14,2) NOT NULL,
    "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_reversed" BOOLEAN NOT NULL DEFAULT false,
    "stock_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "revaluation_reversed" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "variance_account_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,

    CONSTRAINT "purchase_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_returns_business_id_created_at_idx" ON "purchase_returns"("business_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_returns_business_id_supplier_id_idx" ON "purchase_returns"("business_id", "supplier_id");

-- CreateIndex
CREATE INDEX "purchase_returns_business_id_bill_id_idx" ON "purchase_returns"("business_id", "bill_id");

-- CreateIndex
CREATE INDEX "purchase_returns_business_id_debit_note_date_idx" ON "purchase_returns"("business_id", "debit_note_date");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_business_id_id_key" ON "purchase_returns"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_business_id_debit_note_number_key" ON "purchase_returns"("business_id", "debit_note_number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_business_id_idempotency_key_key" ON "purchase_returns"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "purchase_return_lines_business_id_return_id_idx" ON "purchase_return_lines"("business_id", "return_id");

-- CreateIndex
CREATE INDEX "purchase_return_lines_business_id_bill_line_id_idx" ON "purchase_return_lines"("business_id", "bill_line_id");

-- CreateIndex
CREATE INDEX "purchase_return_lines_business_id_receipt_line_id_idx" ON "purchase_return_lines"("business_id", "receipt_line_id");

-- CreateIndex
CREATE INDEX "purchase_return_lines_business_id_inventory_item_id_idx" ON "purchase_return_lines"("business_id", "inventory_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_bill_lines_business_id_id_key" ON "purchase_bill_lines"("business_id", "id");

-- AddForeignKey
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_business_id_supplier_id_fkey" FOREIGN KEY ("business_id", "supplier_id") REFERENCES "suppliers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_business_id_bill_id_fkey" FOREIGN KEY ("business_id", "bill_id") REFERENCES "purchase_bills"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_business_id_return_id_fkey" FOREIGN KEY ("business_id", "return_id") REFERENCES "purchase_returns"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_business_id_bill_line_id_fkey" FOREIGN KEY ("business_id", "bill_line_id") REFERENCES "purchase_bill_lines"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_business_id_receipt_line_id_fkey" FOREIGN KEY ("business_id", "receipt_line_id") REFERENCES "purchase_receipt_lines"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_business_id_inventory_item_id_fkey" FOREIGN KEY ("business_id", "inventory_item_id") REFERENCES "inventory_items"("business_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;



-- SQL-only CHECKs (the service computes and validates first; these hold the line).
ALTER TABLE "purchase_returns"
  ADD CONSTRAINT "purchase_returns_kind_check"
    CHECK (("kind" = 'bill' AND "bill_id" IS NOT NULL AND "against_invoice_no" IS NOT NULL)
        OR ("kind" = 'stock' AND "bill_id" IS NULL)),
  ADD CONSTRAINT "purchase_returns_reason_check"
    CHECK ("reason_code" IN ('damaged', 'defective', 'wrong_item', 'excess', 'quality', 'expired', 'other')
           AND (("kind" = 'bill' AND "reason_code" <> 'other') OR "note" IS NOT NULL)),
  ADD CONSTRAINT "purchase_returns_supply_type_check"
    CHECK ("supply_type" IS NULL OR "supply_type" IN ('intra', 'inter')),
  -- What the supplier's payable goes down by: the taxable value plus the heads.
  ADD CONSTRAINT "purchase_returns_total_check"
    CHECK ("taxable_amount" > 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0
           AND "total_amount" = "taxable_amount" + "cgst_amount" + "sgst_amount" + "igst_amount"
           AND ("kind" = 'bill' OR "cgst_amount" + "sgst_amount" + "igst_amount" = 0)),
  -- The ITC reversed is never more than the tax on the note, head by head.
  ADD CONSTRAINT "purchase_returns_itc_check"
    CHECK ("itc_reversal_cgst" BETWEEN 0 AND "cgst_amount"
           AND "itc_reversal_sgst" BETWEEN 0 AND "sgst_amount"
           AND "itc_reversal_igst" BETWEEN 0 AND "igst_amount"),
  -- The note's value is what left stock plus what went to the variance account.
  ADD CONSTRAINT "purchase_returns_value_check"
    CHECK ("stock_value" >= 0
           AND "taxable_amount" = "stock_value" + "variance_account_amount");

ALTER TABLE "purchase_return_lines"
  ADD CONSTRAINT "purchase_return_lines_source_check"
    CHECK (("source" = 'stock')
        OR ("source" = 'damaged' AND "bill_line_id" IS NOT NULL AND "receipt_line_id" IS NOT NULL
            AND "stock_value" = 0 AND "revaluation_reversed" = 0)),
  ADD CONSTRAINT "purchase_return_lines_amounts_check"
    CHECK ("qty" > 0 AND "qty_base" >= 0 AND "unit_price" >= 0 AND "taxable_value" > 0
           AND "gst_rate" BETWEEN 0 AND 100 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0 AND "stock_value" >= 0
           AND "taxable_value" = "stock_value" + "variance_account_amount");

-- What returns took back from a bill line never exceeds the line.
ALTER TABLE "purchase_bill_lines"
  ADD CONSTRAINT "purchase_bill_lines_returned_check"
    CHECK ("returned_stock_qty" >= 0 AND "returned_damaged_qty" >= 0
           AND "returned_stock_qty" <= "matched_qty"
           AND "returned_stock_qty" + "returned_damaged_qty" <= "qty"
           AND "returned_taxable" BETWEEN 0 AND "taxable_value"
           AND "returned_cgst" BETWEEN 0 AND "cgst_amount"
           AND "returned_sgst" BETWEEN 0 AND "sgst_amount"
           AND "returned_igst" BETWEEN 0 AND "igst_amount"
           AND ("returned_revalued" = 0
             OR ("revalued_amount" > 0 AND "returned_revalued" BETWEEN 0 AND "revalued_amount")
             OR ("revalued_amount" < 0 AND "returned_revalued" BETWEEN "revalued_amount" AND 0)))
    NOT VALID;
ALTER TABLE "purchase_bill_lines" VALIDATE CONSTRAINT "purchase_bill_lines_returned_check";

ALTER TABLE "purchase_receipt_lines"
  ADD CONSTRAINT "purchase_receipt_lines_returned_damaged_check"
    CHECK ("returned_damaged_qty" >= 0 AND "returned_damaged_qty" <= "damaged_qty") NOT VALID;
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_returned_damaged_check";
