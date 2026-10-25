-- RX-01 scaffolding (retail-erp-plan §6): the accounting outbox, and the
-- enum values the retail + ERP lanes reserve. Hand-authored (dev DB drift:
-- never `prisma migrate dev`); the table statements are what
-- `prisma7 migrate diff` generates for the new `AccountingOutbox` model, plus
-- SQL-only CHECKs and a partial index.
--
-- 1. NEW table `accounting_outbox` (empty). Its FK to `businesses` takes a
--    SHARE ROW EXCLUSIVE lock on `businesses` only while the empty table is
--    validated (milliseconds).
-- 2. Two existing CHECK constraints are widened (drop + add NOT VALID in
--    one transaction, then VALIDATE): `stock_transactions_kind_check` gains transfer_out,
--    transfer_in, purchase_return; `gst_note_counters_kind_check` gains
--    delivery_challan. The new lists are supersets, so every existing row
--    passes; VALIDATE takes only a SHARE UPDATE EXCLUSIVE lock (reads and
--    writes continue) while it scans `stock_transactions`.
--
-- Additive. Rollback = DROP TABLE "accounting_outbox" and restore the two
-- CHECKs to their old lists (only once no row uses a new value).
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "accounting_outbox" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "projected_at" TIMESTAMP(3),

    CONSTRAINT "accounting_outbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_outbox_version_check" CHECK ("version" >= 1),
    -- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
    CONSTRAINT "accounting_outbox_doc_type_check" CHECK ("doc_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment'))
);

-- CreateIndex
CREATE UNIQUE INDEX "accounting_outbox_business_id_doc_type_doc_id_version_key" ON "accounting_outbox"("business_id", "doc_type", "doc_id", "version");

-- Pending rows only, for the projector's claim (SQL only: in
-- schema-drift-allowlist.sql).
CREATE INDEX "accounting_outbox_pending_idx" ON "accounting_outbox"("created_at") WHERE "projected_at" IS NULL;

-- AddForeignKey
ALTER TABLE "accounting_outbox" ADD CONSTRAINT "accounting_outbox_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Swap each CHECK in one short transaction (new inserts are checked by the
-- NOT VALID constraint from the moment it commits), then validate the old
-- rows outside it, under SHARE UPDATE EXCLUSIVE only.
BEGIN;

-- Reserved stock ledger kinds (STOCK_MOVEMENT_KINDS).
ALTER TABLE "stock_transactions" DROP CONSTRAINT IF EXISTS "stock_transactions_kind_check";
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_kind_check"
    CHECK ("kind" IN ('sale', 'sale_reversal', 'waste', 'receive', 'add', 'remove', 'adjust',
                      'count_variance', 'production_in', 'production_out', 'return_restock',
                      'transfer_out', 'transfer_in', 'purchase_return')) NOT VALID;

-- Reserved note series (GST_NOTE_SERIES_KINDS).
ALTER TABLE "gst_note_counters" DROP CONSTRAINT IF EXISTS "gst_note_counters_kind_check";
ALTER TABLE "gst_note_counters" ADD CONSTRAINT "gst_note_counters_kind_check"
    CHECK ("kind" IN ('credit_note', 'debit_note', 'delivery_challan')) NOT VALID;

COMMIT;

ALTER TABLE "stock_transactions" VALIDATE CONSTRAINT "stock_transactions_kind_check";
ALTER TABLE "gst_note_counters" VALIDATE CONSTRAINT "gst_note_counters_kind_check";
