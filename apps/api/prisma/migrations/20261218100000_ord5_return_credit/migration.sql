-- ORD-5 (foundations plan §4, retail-plan §2.3): exchanges and return credit.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the statements are
-- what `prisma7 migrate diff` generates for the schema change, plus two CHECK
-- constraints Prisma can't model.
--
-- 1. Three NULLABLE columns on `sales_returns` (metadata-only in Postgres 11+:
--    no rewrite, a brief ACCESS EXCLUSIVE lock on a small new table).
-- 2. One NEW table `return_credit_redemptions`, keyed by business_id.
-- 3. CHECKs: the balance stays within [0, credit_amount] (a last line of
--    defence against a double spend; the service already checks under the
--    row lock) and a redemption is positive. `sales_returns` rows written so
--    far have NULL credit columns, which satisfy the CHECK; adding it scans
--    that (small) table once.
--
-- Nothing on `orders`, `payments` or `refunds` changes.
-- Additive; rollback = DROP TABLE "return_credit_redemptions"; ALTER TABLE
-- "sales_returns" DROP CONSTRAINT "sales_returns_credit_balance_check",
-- DROP COLUMN "credit_amount", DROP COLUMN "credit_balance",
-- DROP COLUMN "credit_expires_at".
-- Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "sales_returns" ADD COLUMN     "credit_amount" DECIMAL(12,2),
ADD COLUMN     "credit_balance" DECIMAL(12,2),
ADD COLUMN     "credit_expires_at" TIMESTAMP(3);

ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_credit_balance_check"
  CHECK ("credit_balance" IS NULL OR ("credit_amount" IS NOT NULL AND "credit_balance" >= 0 AND "credit_balance" <= "credit_amount"));

-- CreateTable
CREATE TABLE "return_credit_redemptions" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "return_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "balance_after" DECIMAL(12,2) NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_credit_redemptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_credit_redemptions_amount_check" CHECK ("amount" > 0 AND "balance_after" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "return_credit_redemptions_payment_id_key" ON "return_credit_redemptions"("payment_id");

-- CreateIndex
CREATE INDEX "return_credit_redemptions_business_id_return_id_idx" ON "return_credit_redemptions"("business_id", "return_id");

-- AddForeignKey
ALTER TABLE "return_credit_redemptions" ADD CONSTRAINT "return_credit_redemptions_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sales_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_credit_redemptions" ADD CONSTRAINT "return_credit_redemptions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
