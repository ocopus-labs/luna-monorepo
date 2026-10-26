-- RX-29 (retail-erp-plan §6 lane E): purchase and stock postings. Hand-authored
-- (dev DB drift: never `prisma migrate dev`).
--
-- Three accounting document types join ACCOUNTING_DOC_TYPES (@ocopus/domain
-- accounting.ts), so the two CHECKs that mirror the list are widened:
--   goods_receipt     a GRN: stock in at landed cost against Goods received
--                     not invoiced (doc id = purchase_receipts.id)
--   stock_movement    a stock movement with no document of its own: a manual
--                     row (doc id = stock_transactions.id) or a production
--                     batch (doc id = the batch id its rows share)
--   supplier_opening  a supplier's opening payable (doc id = suppliers.id)
--
-- Each CHECK is swapped in one short transaction (drop + add NOT VALID: new
-- inserts are checked from the commit on), then validated outside it under
-- SHARE UPDATE EXCLUSIVE only (reads and writes continue). The new lists are
-- supersets, so every existing row passes. No table, column or data change.
--
-- Rollback = restore the two CHECKs to the RX-28 lists (only once no row uses
-- a new value). Not applied to staging/prod by this PR.

BEGIN;

ALTER TABLE "accounting_outbox" DROP CONSTRAINT IF EXISTS "accounting_outbox_doc_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "accounting_outbox" ADD CONSTRAINT "accounting_outbox_doc_type_check"
    CHECK ("doc_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening')) NOT VALID;

ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_source_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_type_check"
    CHECK ("source_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening')) NOT VALID;

COMMIT;

ALTER TABLE "accounting_outbox" VALIDATE CONSTRAINT "accounting_outbox_doc_type_check";
ALTER TABLE "journal_entries" VALIDATE CONSTRAINT "journal_entries_source_type_check";
