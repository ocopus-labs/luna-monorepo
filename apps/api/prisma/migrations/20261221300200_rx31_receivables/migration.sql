-- RX-31 receivables on account (retail-erp-plan §6 lane E): the `on_account`
-- tender puts a bill on the customer's account (a credit sale: the invoice is
-- a sale, no money moved); a customer receipt (`CR-0001`) is money paid
-- against the account, allocated to on-account invoices oldest due first
-- unless named, the rest an advance applied later. The accounting outbox row
-- (doc type `customer_receipt`, already in both CHECKs since RX-01/RX-29) is
-- written in the receipt's transaction; the projector posts Dr cash/bank,
-- Cr Sundry debtors (party = customer id). Receivable per customer =
-- on-account charges − refunds back onto the account − receipts.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the models, plus
-- SQL-only CHECKs.
--
-- 1. customers gains credit_limit (NULL = no credit) and credit_days
--    (DEFAULT 0): catalog-only on PG 11+. Business terms, not personal data.
-- 2. orders gains due_date (DATE NULL): catalog-only. `lock_timeout` keeps
--    the ACCESS EXCLUSIVE wait on this hot table short; on a timeout, rerun.
-- 3. Two NEW tables (empty): customer_receipts, customer_receipt_allocations.
--    Their FKs take SHARE ROW EXCLUSIVE on customers / orders only while the
--    empty tables are validated (instant). No personal data is copied: ids
--    and amounts only.
-- 4. The CHECK on customers is added NOT VALID and then VALIDATEd (SHARE
--    UPDATE EXCLUSIVE: reads and writes continue). Every existing row has
--    credit_limit NULL and credit_days 0, so every row passes.
--
-- Additive. No backfill. After applying, restart the API (prepared
-- statements: a cached `SELECT *` on orders/customers can fail once).
-- Rollback = DROP TABLE customer_receipt_allocations, customer_receipts;
-- DROP the three columns and the CHECK. Not applied to staging/prod by this
-- PR.

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "credit_days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "credit_limit" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "due_date" DATE;

-- CreateTable
CREATE TABLE "customer_receipts" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "customer_id" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "received_into" TEXT,
    "reference" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "allocated_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "drawer_session_id" TEXT,
    "note" TEXT,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_receipt_allocations" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_receipt_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_receipts_business_id_received_on_idx" ON "customer_receipts"("business_id", "received_on" DESC);

-- CreateIndex
CREATE INDEX "customer_receipts_business_id_customer_id_idx" ON "customer_receipts"("business_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_business_id_id_key" ON "customer_receipts"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_business_id_number_key" ON "customer_receipts"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_business_id_idempotency_key_key" ON "customer_receipts"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "customer_receipt_allocations_business_id_receipt_id_idx" ON "customer_receipt_allocations"("business_id", "receipt_id");

-- CreateIndex
CREATE INDEX "customer_receipt_allocations_business_id_order_id_idx" ON "customer_receipt_allocations"("business_id", "order_id");

-- CreateIndex
CREATE INDEX "customer_receipt_allocations_business_id_customer_id_idx" ON "customer_receipt_allocations"("business_id", "customer_id");

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_business_id_customer_id_fkey" FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_business_id_receipt_id_fkey" FOREIGN KEY ("business_id", "receipt_id") REFERENCES "customer_receipts"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_business_id_customer_id_fkey" FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

RESET lock_timeout;

-- SQL-only CHECKs (the service validates first; these hold the line).
ALTER TABLE "customer_receipts"
  ADD CONSTRAINT "customer_receipts_method_check"
    CHECK ("method" IN ('cash', 'upi', 'card', 'bank_transfer', 'cheque')
           AND (("method" = 'cash') = ("received_into" IS NOT NULL))
           AND ("received_into" IS NULL OR "received_into" IN ('cash_drawer', 'cash_in_hand'))
           AND ("method" <> 'cheque' OR coalesce(btrim("reference"), '') <> '')
           AND ((coalesce("received_into", '') = 'cash_drawer') = ("drawer_session_id" IS NOT NULL))),
  -- Never more allocated than received; the rest is the advance.
  ADD CONSTRAINT "customer_receipts_amount_check"
    CHECK ("amount" > 0 AND "allocated_amount" >= 0 AND "allocated_amount" <= "amount");

ALTER TABLE "customer_receipt_allocations"
  ADD CONSTRAINT "customer_receipt_allocations_amount_check" CHECK ("amount" > 0);

ALTER TABLE "customers"
  ADD CONSTRAINT "customers_credit_terms_check"
    CHECK (("credit_limit" IS NULL OR ("credit_limit" >= 0 AND "credit_limit" <= 10000000))
           AND "credit_days" >= 0 AND "credit_days" <= 365) NOT VALID;
ALTER TABLE "customers" VALIDATE CONSTRAINT "customers_credit_terms_check";
