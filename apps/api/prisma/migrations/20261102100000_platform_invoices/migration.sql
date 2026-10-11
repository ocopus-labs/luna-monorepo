-- Razorpay billing phase A (billing-razorpay brief §8.9, BE-INV-01, -11, -12):
-- ocopus becomes the seller of record and issues its own GST tax invoices
-- and credit notes to the businesses it bills. Separate from the
-- restaurants' own invoices (`orders.invoice_number`, `invoice_counters`).
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- ── subscription_payments: which gateway collected it ────────────────────

ALTER TABLE "subscription_payments"
  ADD COLUMN "gateway" TEXT NOT NULL DEFAULT 'dodo',
  ADD COLUMN "gateway_payment_id" TEXT,
  ADD COLUMN "method" TEXT,
  ADD COLUMN "fee_paise" INTEGER,
  ADD COLUMN "fee_tax_paise" INTEGER,
  ADD COLUMN "settlement_id" TEXT,
  ADD COLUMN "invoiced_by" TEXT NOT NULL DEFAULT 'gateway';

-- Every existing row came through the Dodo webhook (the fake gateway only
-- runs in dev/e2e and uses `fake_pay_` ids).
UPDATE "subscription_payments"
   SET "gateway" = CASE WHEN "dodo_payment_id" LIKE 'fake\_pay\_%' THEN 'fake' ELSE 'dodo' END,
       "gateway_payment_id" = "dodo_payment_id";

ALTER TABLE "subscription_payments"
  ADD CONSTRAINT "subscription_payments_gateway_check"
    CHECK ("gateway" IN ('dodo', 'fake', 'razorpay')),
  ADD CONSTRAINT "subscription_payments_invoiced_by_check"
    CHECK ("invoiced_by" IN ('gateway', 'ocopus')),
  ADD CONSTRAINT "subscription_payments_fee_check"
    CHECK (("fee_paise" IS NULL OR "fee_paise" >= 0)
       AND ("fee_tax_paise" IS NULL OR "fee_tax_paise" >= 0));

CREATE UNIQUE INDEX "subscription_payments_gateway_gateway_payment_id_key"
  ON "subscription_payments"("gateway", "gateway_payment_id");

-- ── subscriptions: buyer address for the invoice (BE-INV-12) ─────────────

ALTER TABLE "subscriptions"
  ADD COLUMN "billing_address_line1" TEXT,
  ADD COLUMN "billing_city" TEXT;

-- ── platform_invoices ────────────────────────────────────────────────────

CREATE TABLE "platform_invoices" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "financial_year" TEXT NOT NULL,
    "original_invoice_id" TEXT,
    "restaurant_id" TEXT NOT NULL,
    "subscription_id" TEXT,
    "payment_id" TEXT,
    "refund_id" TEXT,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "supply_from" TIMESTAMP(3),
    "supply_to" TIMESTAMP(3),
    "seller" JSONB NOT NULL,
    "buyer" JSONB NOT NULL,
    "buyer_gstin_state" TEXT,
    "place_of_supply_state" TEXT NOT NULL,
    "supply_type" TEXT NOT NULL,
    "b2b" BOOLEAN NOT NULL,
    "sac" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL DEFAULT 0,
    "sgst_paise" INTEGER NOT NULL DEFAULT 0,
    "igst_paise" INTEGER NOT NULL DEFAULT 0,
    "total_paise" INTEGER NOT NULL,
    "rate_bp" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "payment_ref" TEXT,
    "payment_method" TEXT,
    "einvoice_status" TEXT NOT NULL DEFAULT 'not_required',
    "irn" TEXT,
    "ack_no" TEXT,
    "ack_date" TIMESTAMP(3),
    "signed_qr" TEXT,
    "signed_invoice" JSONB,
    "pdf_key" TEXT,
    "emailed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_invoices_kind_check"
      CHECK ("kind" IN ('invoice', 'credit_note')),
    CONSTRAINT "platform_invoices_series_check"
      CHECK ("series" = "kind"),
    -- CGST Rule 46(b): ≤ 16 characters of letters, digits, '-' and '/'.
    CONSTRAINT "platform_invoices_number_check"
      CHECK (char_length("number") <= 16 AND "number" ~ '^[A-Z0-9/-]+$'),
    CONSTRAINT "platform_invoices_supply_type_check"
      CHECK ("supply_type" IN ('intra', 'inter')),
    CONSTRAINT "platform_invoices_amounts_check"
      CHECK ("taxable_paise" >= 0 AND "cgst_paise" >= 0 AND "sgst_paise" >= 0
         AND "igst_paise" >= 0 AND "total_paise" > 0),
    CONSTRAINT "platform_invoices_sum_check"
      CHECK ("taxable_paise" + "cgst_paise" + "sgst_paise" + "igst_paise" = "total_paise"),
    CONSTRAINT "platform_invoices_heads_check"
      CHECK (("supply_type" = 'intra' AND "igst_paise" = 0)
          OR ("supply_type" = 'inter' AND "cgst_paise" = 0 AND "sgst_paise" = 0)),
    CONSTRAINT "platform_invoices_link_check"
      CHECK (("kind" = 'invoice' AND "original_invoice_id" IS NULL AND "refund_id" IS NULL)
          OR ("kind" = 'credit_note' AND "original_invoice_id" IS NOT NULL)),
    CONSTRAINT "platform_invoices_einvoice_status_check"
      CHECK ("einvoice_status" IN ('not_required', 'pending', 'registered', 'failed', 'cancelled')),
    CONSTRAINT "platform_invoices_rate_check"
      CHECK ("rate_bp" BETWEEN 0 AND 10000)
);

CREATE UNIQUE INDEX "platform_invoices_number_key" ON "platform_invoices"("number");
CREATE INDEX "platform_invoices_restaurant_id_issued_at_idx"
  ON "platform_invoices"("restaurant_id", "issued_at" DESC);
CREATE INDEX "platform_invoices_issued_at_idx" ON "platform_invoices"("issued_at");
CREATE INDEX "platform_invoices_payment_id_idx" ON "platform_invoices"("payment_id");
CREATE INDEX "platform_invoices_original_invoice_id_idx" ON "platform_invoices"("original_invoice_id");

-- One invoice per captured payment, one credit note per refund (BE-INV-06/07).
CREATE UNIQUE INDEX "platform_invoices_one_invoice_per_payment"
  ON "platform_invoices"("payment_id") WHERE "kind" = 'invoice';
CREATE UNIQUE INDEX "platform_invoices_one_credit_note_per_refund"
  ON "platform_invoices"("refund_id") WHERE "kind" = 'credit_note';

-- RESTRICT: tax documents outlive the business (8 years, CGST s.36, D17).
ALTER TABLE "platform_invoices"
  ADD CONSTRAINT "platform_invoices_restaurant_id_fkey"
    FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "platform_invoices_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "subscription_payments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "platform_invoices_refund_id_fkey"
    FOREIGN KEY ("refund_id") REFERENCES "subscription_refunds"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "platform_invoices_original_invoice_id_fkey"
    FOREIGN KEY ("original_invoice_id") REFERENCES "platform_invoices"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── platform_invoice_counters (BE-INV-05) ────────────────────────────────

CREATE TABLE "platform_invoice_counters" (
    "series" TEXT NOT NULL,
    "financial_year" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "platform_invoice_counters_pkey" PRIMARY KEY ("series", "financial_year"),
    CONSTRAINT "platform_invoice_counters_last_number_check" CHECK ("last_number" >= 0)
);

COMMIT;
