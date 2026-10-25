-- RX-20 line discounts, salesperson and commission (retail-erp-plan §6 lane T,
-- §8 Q10). Line discounts need no column: they live on the order line JSON
-- (`orders.items[].lineDiscount`, `items[].soldBy`) like every other line fact.
--
--  1. orders.sales_staff_id: the sale's salesperson (a team member's user id,
--     validated at write time, no FK). A partial index serves the salesperson
--     filter; it covers only orders that name one (none before RX-20), so it is
--     built over an empty set today. On a large production `orders` table build
--     it CONCURRENTLY outside a transaction instead (same definition).
--  2. staff_commissions.order_line_id: the line a row was earned on (null on
--     rows written before RX-20), and sales_return_id: set on a reversal row
--     a return wrote (negative amount and basis). A CHECK keeps every other row
--     non-negative (NOT VALID, then VALIDATE: every existing row is >= 0).
--     The source CHECK gains 'category' (a category rate won).
--  3. commission_category_rates: an outlet's commission rate per category
--     (percentage of net taxable value, or flat per unit).
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). Additive: every new
-- column is nullable, so ADD COLUMN is catalog-only. Rollback = DROP the table,
-- the two indexes, the sign CHECK, the FK and the three columns, and put the
-- source CHECK back to ('service', 'staff').
-- Not applied to staging/prod by this PR.

-- 1. The salesperson.
ALTER TABLE "orders" ADD COLUMN "sales_staff_id" TEXT;

CREATE INDEX "orders_business_id_sales_staff_id_created_at_idx"
  ON "orders" ("business_id", "sales_staff_id", "created_at" DESC)
  WHERE "sales_staff_id" IS NOT NULL;

-- 2. Commission rows: the line, and the return that reversed it.
ALTER TABLE "staff_commissions" ADD COLUMN "order_line_id" TEXT,
ADD COLUMN "sales_return_id" TEXT;

ALTER TABLE "staff_commissions"
  ADD CONSTRAINT "staff_commissions_sales_return_id_fkey"
  FOREIGN KEY ("sales_return_id") REFERENCES "sales_returns"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "staff_commissions_sales_return_id_idx" ON "staff_commissions"("sales_return_id");

ALTER TABLE "staff_commissions"
  ADD CONSTRAINT "staff_commissions_reversal_sign_check"
  CHECK ("sales_return_id" IS NOT NULL OR ("amount" >= 0 AND "basis_amount" >= 0)) NOT VALID;
ALTER TABLE "staff_commissions" VALIDATE CONSTRAINT "staff_commissions_reversal_sign_check";

-- A category rate is a third rule (`source = 'category'`). Widening an IN
-- list: every existing row is 'service' or 'staff', so the new CHECK holds.
ALTER TABLE "staff_commissions" DROP CONSTRAINT "staff_commissions_source_check";
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_source_check"
    CHECK ("source" IN ('service', 'category', 'staff')) NOT VALID;
ALTER TABLE "staff_commissions" VALIDATE CONSTRAINT "staff_commissions_source_check";

-- 3. Category rates, per outlet.
CREATE TABLE "commission_category_rates" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "rate_type" TEXT NOT NULL,
    "rate_value" DECIMAL(10,2) NOT NULL,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commission_category_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "commission_category_rates_rate_check" CHECK (
      "rate_type" IN ('percentage', 'flat')
      AND "rate_value" >= 0
      AND ("rate_type" <> 'percentage' OR "rate_value" <= 100)
    )
);

CREATE UNIQUE INDEX "commission_category_rates_business_id_category_id_key"
  ON "commission_category_rates"("business_id", "category_id");

ALTER TABLE "commission_category_rates"
  ADD CONSTRAINT "commission_category_rates_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
