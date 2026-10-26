-- RX-07 vendor payments and payables (retail-erp-plan §6 lane A): payments
-- to suppliers (cash, bank transfer, UPI, cheque with its number) from a money
-- account (the till's open drawer, cash in hand, or the bank), allocated to
-- posted purchase bills and/or the supplier's opening payable (oldest due
-- first unless named); what is left is an advance applied later. The
-- accounting outbox row (doc type `vendor_payment`, RX-01) is written in the
-- same transaction; a drawer payment is a `payout` in the open drawer session
-- (cash_drawer_sessions.cash_out, no schema change). Payable per supplier =
-- opening + posted bills − debit notes − payments.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the models, plus
-- SQL-only CHECKs.
--
-- 1. purchase_bills gains paid_amount and suppliers gains opening_paid (both
--    DEFAULT 0, catalog-only): the allocation counters kept under the bill's
--    and the supplier's row locks.
-- 2. Two NEW tables (empty): vendor_payments, vendor_payment_allocations.
--    Their composite FKs take SHARE ROW EXCLUSIVE on suppliers /
--    purchase_bills / vendor_payments only while the empty tables are
--    validated.
-- 3. CHECKs on the existing tables are added NOT VALID and then VALIDATEd
--    (SHARE UPDATE EXCLUSIVE: reads and writes continue). Every existing row
--    has the new columns at 0, so every row passes.
--
-- Additive. No backfill: existing bills and opening balances start unpaid.
-- Rollback = DROP TABLE vendor_payment_allocations, vendor_payments; DROP the
-- two columns and their CHECKs. Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "purchase_bills" ADD COLUMN     "paid_amount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN     "opening_paid" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "vendor_payments" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "paid_from" TEXT NOT NULL,
    "reference" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "allocated_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "drawer_session_id" TEXT,
    "note" TEXT,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_payment_allocations" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "bill_id" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_payments_business_id_paid_on_idx" ON "vendor_payments"("business_id", "paid_on" DESC);

-- CreateIndex
CREATE INDEX "vendor_payments_business_id_supplier_id_idx" ON "vendor_payments"("business_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_payments_business_id_id_key" ON "vendor_payments"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_payments_business_id_number_key" ON "vendor_payments"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_payments_business_id_idempotency_key_key" ON "vendor_payments"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "vendor_payment_allocations_business_id_payment_id_idx" ON "vendor_payment_allocations"("business_id", "payment_id");

-- CreateIndex
CREATE INDEX "vendor_payment_allocations_business_id_bill_id_idx" ON "vendor_payment_allocations"("business_id", "bill_id");

-- CreateIndex
CREATE INDEX "vendor_payment_allocations_business_id_supplier_id_idx" ON "vendor_payment_allocations"("business_id", "supplier_id");

-- AddForeignKey
ALTER TABLE "vendor_payments" ADD CONSTRAINT "vendor_payments_business_id_supplier_id_fkey" FOREIGN KEY ("business_id", "supplier_id") REFERENCES "suppliers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payment_allocations" ADD CONSTRAINT "vendor_payment_allocations_business_id_payment_id_fkey" FOREIGN KEY ("business_id", "payment_id") REFERENCES "vendor_payments"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payment_allocations" ADD CONSTRAINT "vendor_payment_allocations_business_id_supplier_id_fkey" FOREIGN KEY ("business_id", "supplier_id") REFERENCES "suppliers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payment_allocations" ADD CONSTRAINT "vendor_payment_allocations_business_id_bill_id_fkey" FOREIGN KEY ("business_id", "bill_id") REFERENCES "purchase_bills"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- SQL-only CHECKs (the service computes and validates first; these hold the line).
ALTER TABLE "vendor_payments"
  ADD CONSTRAINT "vendor_payments_method_check"
    CHECK ("method" IN ('cash', 'bank_transfer', 'upi', 'cheque')
           AND "paid_from" IN ('cash_drawer', 'cash_in_hand', 'bank')
           AND (("method" = 'cash') = ("paid_from" IN ('cash_drawer', 'cash_in_hand')))
           AND ("method" <> 'cheque' OR coalesce(btrim("reference"), '') <> '')
           AND (("paid_from" = 'cash_drawer') = ("drawer_session_id" IS NOT NULL))),
  -- Never more allocated than paid; the rest is the advance.
  ADD CONSTRAINT "vendor_payments_amount_check"
    CHECK ("amount" > 0 AND "allocated_amount" >= 0 AND "allocated_amount" <= "amount");

ALTER TABLE "vendor_payment_allocations"
  ADD CONSTRAINT "vendor_payment_allocations_target_check"
    CHECK ("amount" > 0
           AND (("target" = 'bill' AND "bill_id" IS NOT NULL)
             OR ("target" = 'opening' AND "bill_id" IS NULL)));

-- A bill is never paid more than its total (the service also takes off its
-- debit notes, under the bill's row lock).
ALTER TABLE "purchase_bills"
  ADD CONSTRAINT "purchase_bills_paid_check"
    CHECK ("paid_amount" >= 0 AND "paid_amount" <= greatest("total_amount", 0)) NOT VALID;
ALTER TABLE "purchase_bills" VALIDATE CONSTRAINT "purchase_bills_paid_check";

-- Only a positive opening balance is paid, and never more than it.
ALTER TABLE "suppliers"
  ADD CONSTRAINT "suppliers_opening_paid_check"
    CHECK ("opening_paid" >= 0 AND "opening_paid" <= greatest("opening_balance", 0)) NOT VALID;
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_opening_paid_check";
