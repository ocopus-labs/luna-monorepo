-- RX-11 inter-GSTIN transfer invoice (retail-erp-plan §6 lane S). Hand-authored
-- (dev DB drift: never `prisma migrate dev`).
--
-- Two outlets of one entity on two GSTINs are distinct persons (CGST s.25(4)):
-- a movement between them is a supply (Schedule I para 2) on a tax invoice
-- from the source's `transfer_invoice` series, with IGST across states or
-- CGST + SGST within one. The destination books the input tax credit on
-- close; a short receipt is credited by a credit note from the source's
-- `credit_note` series.
--
-- 1. `stock_transfers`: document kind, the destination GSTIN, the invoice
--    (number, FY, date, valuation, supply type, place of supply, taxable
--    value and heads, total), the destination's ITC and the credit note
--    (value set on close, number on issue). Every new column is nullable or
--    has a constant default: no table rewrite; existing transfers become
--    `challan` with zero amounts (which is what they are).
-- 2. `stock_transfer_lines`: the line's rate, taxable value, heads and its
--    credit-note share (constant defaults).
-- 3. Two unique indexes for the new numbers per source outlet (NULLs never
--    clash). RX-09's tables are small and weeks old, so a plain CREATE
--    UNIQUE INDEX is fine.
-- 4. CHECKs, added NOT VALID then VALIDATEd (existing rows all pass: they
--    are challans with zero amounts). RX-09's `stock_transfers_challan_check`
--    (a challan number exactly when dispatched) becomes: a dispatched
--    transfer carries its document's number, the challan's or the invoice's.
-- 5. `gst_note_counters_kind_check` gains `transfer_invoice`, and
--    `einvoice_documents_source_kind_check` gains `transfer_credit_note`
--    (the CRN of a transfer credit note). Both NOT VALID, then VALIDATE.
--
-- Additive. Rollback: drop the two indexes, the new CHECKs and columns, and
-- restore the two kind CHECKs without the new values.
-- Not applied to staging/prod by this PR.

ALTER TABLE "stock_transfers"
    ADD COLUMN "document_kind" TEXT NOT NULL DEFAULT 'challan',
    ADD COLUMN "to_gstin" TEXT,
    ADD COLUMN "invoice_number" TEXT,
    ADD COLUMN "invoice_financial_year" TEXT,
    ADD COLUMN "invoice_date" DATE,
    ADD COLUMN "valuation" TEXT,
    ADD COLUMN "supply_type" TEXT,
    ADD COLUMN "place_of_supply" TEXT,
    ADD COLUMN "taxable_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "invoice_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "itc_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "itc_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "itc_igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "itc_booked_at" TIMESTAMP(3),
    ADD COLUMN "credit_note_taxable" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "credit_note_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "credit_note_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "credit_note_igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "credit_note_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "credit_note_number" TEXT,
    ADD COLUMN "credit_note_financial_year" TEXT,
    ADD COLUMN "credit_note_date" DATE,
    ADD COLUMN "credit_note_key" TEXT,
    ADD COLUMN "credit_note_hash" TEXT,
    ADD COLUMN "credit_note_issued_by" TEXT,
    ADD COLUMN "credit_note_issued_at" TIMESTAMP(3);

ALTER TABLE "stock_transfer_lines"
    ADD COLUMN "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN "taxable_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cn_taxable" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cn_cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cn_sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "cn_igst" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_business_id_invoice_number_key" ON "stock_transfers"("business_id", "invoice_number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_business_id_credit_note_number_key" ON "stock_transfers"("business_id", "credit_note_number");

ALTER TABLE "stock_transfers"
    ADD CONSTRAINT "stock_transfers_document_kind_check"
        CHECK ("document_kind" IN ('challan', 'invoice')) NOT VALID,
    ADD CONSTRAINT "stock_transfers_document_numbers_check"
        CHECK (("document_kind" = 'challan' OR "challan_number" IS NULL)
           AND ("document_kind" = 'invoice' OR ("invoice_number" IS NULL AND "credit_note_number" IS NULL))) NOT VALID,
    ADD CONSTRAINT "stock_transfers_valuation_check"
        CHECK ("valuation" IS NULL OR "valuation" IN ('wac', 'cost_plus_10')) NOT VALID,
    ADD CONSTRAINT "stock_transfers_supply_type_check"
        CHECK ("supply_type" IS NULL
            OR ("supply_type" = 'intra' AND "igst_amount" = 0 AND "credit_note_igst" = 0)
            OR ("supply_type" = 'inter' AND "cgst_amount" = 0 AND "sgst_amount" = 0
                AND "credit_note_cgst" = 0 AND "credit_note_sgst" = 0)) NOT VALID,
    ADD CONSTRAINT "stock_transfers_invoice_amounts_check"
        CHECK ("taxable_value" >= 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0 AND "igst_amount" >= 0
           AND "invoice_total" = "taxable_value" + "cgst_amount" + "sgst_amount" + "igst_amount") NOT VALID,
    ADD CONSTRAINT "stock_transfers_credit_note_amounts_check"
        CHECK ("credit_note_taxable" >= 0 AND "credit_note_cgst" >= 0 AND "credit_note_sgst" >= 0
           AND "credit_note_igst" >= 0
           AND "credit_note_total" = "credit_note_taxable" + "credit_note_cgst" + "credit_note_sgst" + "credit_note_igst"
           AND "credit_note_taxable" <= "taxable_value"
           AND ("credit_note_number" IS NULL OR "credit_note_total" > 0)) NOT VALID,
    ADD CONSTRAINT "stock_transfers_itc_check"
        CHECK ("itc_cgst" >= 0 AND "itc_sgst" >= 0 AND "itc_igst" >= 0
           AND "itc_cgst" + "itc_sgst" + "itc_igst"
               <= "cgst_amount" + "sgst_amount" + "igst_amount") NOT VALID;

ALTER TABLE "stock_transfer_lines"
    ADD CONSTRAINT "stock_transfer_lines_tax_check"
        CHECK ("gst_rate" >= 0 AND "gst_rate" <= 100
           AND "taxable_value" >= 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0 AND "igst_amount" >= 0
           AND "cn_taxable" >= 0 AND "cn_taxable" <= "taxable_value"
           AND "cn_cgst" >= 0 AND "cn_sgst" >= 0 AND "cn_igst" >= 0) NOT VALID;

ALTER TABLE "stock_transfers" DROP CONSTRAINT IF EXISTS "stock_transfers_challan_check";
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_challan_check"
    CHECK (("document_kind" = 'challan' AND ("challan_number" IS NULL) = ("dispatched_at" IS NULL))
        OR ("document_kind" = 'invoice' AND ("invoice_number" IS NULL) = ("dispatched_at" IS NULL))) NOT VALID;

ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_challan_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_document_kind_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_document_numbers_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_valuation_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_supply_type_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_invoice_amounts_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_credit_note_amounts_check";
ALTER TABLE "stock_transfers" VALIDATE CONSTRAINT "stock_transfers_itc_check";
ALTER TABLE "stock_transfer_lines" VALIDATE CONSTRAINT "stock_transfer_lines_tax_check";

-- The transfer invoice series (`INV2627/B000001`).
ALTER TABLE "gst_note_counters" DROP CONSTRAINT IF EXISTS "gst_note_counters_kind_check";
ALTER TABLE "gst_note_counters" ADD CONSTRAINT "gst_note_counters_kind_check"
    CHECK ("kind" IN ('credit_note', 'debit_note', 'delivery_challan', 'transfer_invoice')) NOT VALID;
ALTER TABLE "gst_note_counters" VALIDATE CONSTRAINT "gst_note_counters_kind_check";

-- A transfer credit note is its own e-invoice document (CRN).
ALTER TABLE "einvoice_documents" DROP CONSTRAINT IF EXISTS "einvoice_documents_source_kind_check";
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_source_kind_check"
    CHECK ("source_kind" IN ('order', 'refund', 'debit_note', 'transfer', 'transfer_credit_note')) NOT VALID;
ALTER TABLE "einvoice_documents" VALIDATE CONSTRAINT "einvoice_documents_source_kind_check";
