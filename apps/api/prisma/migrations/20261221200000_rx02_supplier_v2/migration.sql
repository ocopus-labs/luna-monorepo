-- RX-02 supplier v2 (retail-erp-plan §6 lane A): supplier code, GST state
-- code, PAN, structured address (city, PIN code), credit days, sealed bank
-- details, and the opening payable that RX-07 opens the supplier ledger with.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the column and
-- index statements are what `prisma7 migrate diff` generates for the model,
-- plus SQL-only CHECKs.
--
-- Every new column is nullable or has a constant default, so ADD COLUMN is a
-- catalog-only change (no table rewrite). The unique index on
-- (business_id, code) is built over a column that is NULL on every existing
-- row; `suppliers` is a small table (a few hundred rows a business), so a
-- plain CREATE UNIQUE INDEX is used. The CHECKs are added NOT VALID and then
-- validated (every existing row has NULL / 0, so they pass).
--
-- `bank_details` holds an `encryptField` envelope (`v1:<kid>:…`) of
-- `{ holder, accountNumber, ifsc }`; it is registered in
-- `ENCRYPTED_COLUMNS` for key rotation.
--
-- Additive. Rollback = DROP the index, the eight CHECKs and the eleven columns.
-- Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN     "bank_account_last4" TEXT,
ADD COLUMN     "bank_details" TEXT,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "code" TEXT,
ADD COLUMN     "credit_days" INTEGER,
ADD COLUMN     "opening_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "opening_balance_currency" TEXT,
ADD COLUMN     "opening_balance_on" DATE,
ADD COLUMN     "pan" TEXT,
ADD COLUMN     "pincode" TEXT,
ADD COLUMN     "state_code" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_business_id_code_key" ON "suppliers"("business_id", "code");

-- SQL-only CHECKs (the service validates first; these hold the line).
ALTER TABLE "suppliers"
  ADD CONSTRAINT "suppliers_state_code_check"
    CHECK ("state_code" IS NULL OR "state_code" ~ '^[0-9]{2}$') NOT VALID,
  ADD CONSTRAINT "suppliers_pan_check"
    CHECK ("pan" IS NULL OR "pan" ~ '^[A-Z]{5}[0-9]{4}[A-Z]$') NOT VALID,
  ADD CONSTRAINT "suppliers_pincode_check"
    CHECK ("pincode" IS NULL OR "pincode" ~ '^[1-9][0-9]{5}$') NOT VALID,
  ADD CONSTRAINT "suppliers_credit_days_check"
    CHECK ("credit_days" IS NULL OR "credit_days" BETWEEN 0 AND 365) NOT VALID,
  ADD CONSTRAINT "suppliers_bank_last4_check"
    CHECK (
      ("bank_details" IS NULL AND "bank_account_last4" IS NULL)
      OR ("bank_details" IS NOT NULL AND "bank_account_last4" IS NOT NULL
          AND "bank_account_last4" ~ '^[0-9]{4}$')
    ) NOT VALID,
  ADD CONSTRAINT "suppliers_code_check"
    CHECK ("code" IS NULL OR ("code" = upper("code") AND length("code") BETWEEN 1 AND 20)) NOT VALID,
  ADD CONSTRAINT "suppliers_opening_balance_currency_check"
    CHECK ("opening_balance_currency" IS NULL OR "opening_balance_currency" ~ '^[A-Z]{3}$') NOT VALID,
  -- A non-zero opening balance always carries the currency it was written in.
  ADD CONSTRAINT "suppliers_opening_balance_stamped_check"
    CHECK ("opening_balance" = 0 OR "opening_balance_currency" IS NOT NULL) NOT VALID;

ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_state_code_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_pan_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_pincode_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_credit_days_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_bank_last4_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_code_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_opening_balance_currency_check";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_opening_balance_stamped_check";
