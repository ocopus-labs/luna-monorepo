-- RX-45 (retail-erp-plan §6 M2, lane E): balance sheet, opening balances and
-- period close with a hard lock. Hand-authored (dev DB drift: never `prisma
-- migrate dev`); the table statements are what `prisma7 migrate diff` gives
-- for the new LedgerOpening / CustomerOpeningBalance / LedgerPeriodClose
-- models, plus SQL-only CHECKs and triggers.
--
-- 1. `opening_balance` joins ACCOUNTING_DOC_TYPES (@ocopus/domain
--    accounting.ts): the opening journal entry of a business that moves to
--    Luna from another system (doc id = ledger_openings.id). The two CHECKs
--    that mirror the list are widened (drop + add NOT VALID in one short
--    transaction, VALIDATE outside it under SHARE UPDATE EXCLUSIVE only; the
--    new lists are supersets, so every row passes). The lists also carry
--    RX-48's `wallet_entry` and `gift_voucher` (its migration
--    20261221700300 widens the same CHECKs), so whichever of the two lands
--    second keeps both.
-- 2. Three NEW, empty tables: ledger_openings (one per business),
--    customer_opening_balances (a customer's opening receivable, one per
--    customer: ids and amounts only, no personal data) and
--    ledger_period_closes (one row per month close, with its checklist).
-- 3. customer_receipt_allocations: a receipt may now pay a customer's
--    opening balance (`target = 'opening'`, no order), as vendor payments
--    pay a supplier's (RX-07). `target` is a constant-default column (catalog
--    only, no rewrite); `order_id` loses NOT NULL (catalog only); the new
--    CHECK is added NOT VALID and VALIDATEd (every existing row is an
--    invoice allocation with an order).
-- 4. The hard lock: `ledger_period_locks.locked_through` can't move back
--    (reopen) unless the transaction set `luna.ledger_reopen = on` (the
--    owner-only reopen path, audited with a reason), or the business row is
--    gone (cascade on purge).
--
-- Rollback = DROP TABLE ledger_period_closes, customer_opening_balances,
-- ledger_openings; DROP TRIGGER ledger_period_locks_no_reopen ON
-- ledger_period_locks; DROP FUNCTION ledger_period_lock_no_reopen();
-- ALTER TABLE customer_receipt_allocations DROP CONSTRAINT
-- customer_receipt_allocations_target_check, DROP COLUMN target, ALTER
-- COLUMN order_id SET NOT NULL (only once no opening allocation exists);
-- restore the two doc-type CHECKs to the RX-29 lists (only once no row uses
-- `opening_balance`). Not applied to staging/prod by this PR.

-- ── 1. Doc type ─────────────────────────────────────────────────────────

BEGIN;

ALTER TABLE "accounting_outbox" DROP CONSTRAINT IF EXISTS "accounting_outbox_doc_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "accounting_outbox" ADD CONSTRAINT "accounting_outbox_doc_type_check"
    CHECK ("doc_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening',
        'wallet_entry', 'gift_voucher', 'opening_balance')) NOT VALID;

ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_source_type_check";
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_type_check"
    CHECK ("source_type" IN (
        'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
        'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
        'transfer_challan', 'transfer_invoice', 'stock_adjustment',
        'goods_receipt', 'stock_movement', 'supplier_opening',
        'wallet_entry', 'gift_voucher', 'opening_balance')) NOT VALID;

COMMIT;

ALTER TABLE "accounting_outbox" VALIDATE CONSTRAINT "accounting_outbox_doc_type_check";
ALTER TABLE "journal_entries" VALIDATE CONSTRAINT "journal_entries_source_type_check";

-- ── 2. New tables ───────────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "ledger_openings" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "go_live_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "cash" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "bank" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "stock_declared" DECIMAL(14,2),
    "capital" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "balancing_to" TEXT NOT NULL DEFAULT 'retained_earnings',
    "debtors" JSONB NOT NULL DEFAULT '[]',
    "stock_suspense" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "opening_adjustment" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "balancing_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "posted_at" TIMESTAMPTZ(3),
    "posted_by" TEXT,
    "updated_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ledger_openings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_opening_balances" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paid" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "as_of" DATE NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_opening_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_period_closes" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "closed_through" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'closed',
    "checklist" JSONB NOT NULL,
    "closed_by" TEXT NOT NULL,
    "closed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopened_by" TEXT,
    "reopened_at" TIMESTAMPTZ(3),
    "reopen_reason" TEXT,

    CONSTRAINT "ledger_period_closes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_openings_business_id_key" ON "ledger_openings"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_openings_business_id_id_key" ON "ledger_openings"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_opening_balances_business_id_customer_id_key" ON "customer_opening_balances"("business_id", "customer_id");

-- CreateIndex
CREATE INDEX "ledger_period_closes_business_id_closed_at_idx" ON "ledger_period_closes"("business_id", "closed_at" DESC);

-- AddForeignKey
ALTER TABLE "ledger_openings" ADD CONSTRAINT "ledger_openings_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_opening_balances" ADD CONSTRAINT "customer_opening_balances_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_opening_balances" ADD CONSTRAINT "customer_opening_balances_business_id_customer_id_fkey" FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_period_closes" ADD CONSTRAINT "ledger_period_closes_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SQL-only CHECKs (the service validates first; these hold the line).
ALTER TABLE "ledger_openings" ADD CONSTRAINT "ledger_openings_status_check"
    CHECK ("status" IN ('draft', 'posted')
           AND (("status" = 'posted') = ("posted_at" IS NOT NULL)));
ALTER TABLE "ledger_openings" ADD CONSTRAINT "ledger_openings_balancing_to_check"
    CHECK ("balancing_to" IN ('capital', 'retained_earnings'));
ALTER TABLE "ledger_openings" ADD CONSTRAINT "ledger_openings_amounts_check"
    CHECK ("cash" >= 0 AND ("stock_declared" IS NULL OR "stock_declared" >= 0)
           AND "stock_suspense" >= 0 AND "capital" >= 0
           AND jsonb_typeof("debtors") = 'array');
ALTER TABLE "ledger_openings" ADD CONSTRAINT "ledger_openings_currency_check"
    CHECK ("currency" ~ '^[A-Z]{3}$');

ALTER TABLE "customer_opening_balances" ADD CONSTRAINT "customer_opening_balances_amount_check"
    CHECK ("amount" > 0 AND "paid" >= 0 AND "paid" <= "amount");
ALTER TABLE "customer_opening_balances" ADD CONSTRAINT "customer_opening_balances_currency_check"
    CHECK ("currency" ~ '^[A-Z]{3}$');

ALTER TABLE "ledger_period_closes" ADD CONSTRAINT "ledger_period_closes_status_check"
    CHECK ("status" IN ('closed', 'reopened')
           AND (("status" = 'reopened') = ("reopened_at" IS NOT NULL))
           AND ("status" = 'closed' OR length(btrim(coalesce("reopen_reason", ''))) >= 10));
ALTER TABLE "ledger_period_closes" ADD CONSTRAINT "ledger_period_closes_month_check"
    CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- ── 3. Receipt allocations to an opening balance ────────────────────────

ALTER TABLE "customer_receipt_allocations"
  ADD COLUMN "target" TEXT NOT NULL DEFAULT 'invoice',
  ALTER COLUMN "order_id" DROP NOT NULL;

ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_target_check"
    CHECK ("target" IN ('invoice', 'opening')
           AND (("target" = 'invoice') = ("order_id" IS NOT NULL))) NOT VALID;
ALTER TABLE "customer_receipt_allocations" VALIDATE CONSTRAINT "customer_receipt_allocations_target_check";

-- ── 4. A closed period reopens only on the reopen path ──────────────────

CREATE OR REPLACE FUNCTION "ledger_period_lock_no_reopen"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_setting('luna.ledger_reopen', true) = 'on'
     OR current_setting('luna.ledger_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- The business went (offboarding purge / cascade).
    IF NOT EXISTS (SELECT 1 FROM businesses WHERE id = OLD.business_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'PERIOD_REOPEN_REQUIRED: the books are closed through %; reopen with a reason',
      OLD.locked_through USING ERRCODE = '55000';
  END IF;
  IF NEW.locked_through < OLD.locked_through THEN
    RAISE EXCEPTION 'PERIOD_REOPEN_REQUIRED: the books are closed through %; reopen with a reason',
      OLD.locked_through USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "ledger_period_locks_no_reopen"
  BEFORE UPDATE OR DELETE ON "ledger_period_locks"
  FOR EACH ROW EXECUTE FUNCTION "ledger_period_lock_no_reopen"();
