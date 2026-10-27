-- RX-48 (retail-erp-plan §6 lane T): stored value reaches the books.
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- Two accounting document types join ACCOUNTING_DOC_TYPES (@ocopus/domain
-- accounting.ts), so the two CHECKs that mirror the list are widened:
--   wallet_entry   a wallet top-up or an exchange slip moved into a wallet
--                  (doc id = wallet_entries.id)
--   gift_voucher   a gift voucher's sale, void and expiry
--                  (doc id = gift_vouchers.id)
--
-- Its own folder, sorted after 20261221700100_rx29_ledger_doc_types (which
-- rewrote both CHECKs): the RX-48 tables (20261221300300_rx48_stored_value)
-- sort in lane T's block, before RX-28 created `journal_entries`.
--
-- Each CHECK is swapped in one short transaction (drop + add NOT VALID: new
-- inserts are checked from the commit on), then validated outside it under
-- SHARE UPDATE EXCLUSIVE only (reads and writes continue). The new lists are
-- supersets, so every existing row passes. No table, column or data change.
--
-- Rollback = restore the two CHECKs to the RX-29 lists (only once no row uses
-- a new value). Not applied to staging/prod by this PR.

BEGIN;

ALTER TABLE "accounting_outbox" DROP CONSTRAINT IF EXISTS "accounting_outbox_doc_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "accounting_outbox" ADD CONSTRAINT "accounting_outbox_doc_type_check"
    CHECK ("doc_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening',
        'wallet_entry', 'gift_voucher')) NOT VALID;

ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_source_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_type_check"
    CHECK ("source_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening',
        'wallet_entry', 'gift_voucher')) NOT VALID;

COMMIT;

ALTER TABLE "accounting_outbox" VALIDATE CONSTRAINT "accounting_outbox_doc_type_check";
ALTER TABLE "journal_entries" VALIDATE CONSTRAINT "journal_entries_source_type_check";
