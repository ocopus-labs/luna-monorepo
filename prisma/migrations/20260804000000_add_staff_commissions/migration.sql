-- Staff commission: what one member earned on one order line.
--
-- Phase 4 of docs/SALON-VERTICAL-SPEC.md. One new table plus two nullable
-- columns on an existing one, so this is safe to apply while the app is
-- running -- no rewrite, no default backfill, no lock beyond the brief ACCESS
-- EXCLUSIVE that ADD COLUMN ... NULL takes.
--
-- Hand-authored per CLAUDE.md: the dev DB has drifted and `prisma migrate dev`
-- would reset it.
--
-- Every input to the figure is a column rather than a join. `basis_amount`,
-- `rate_type`, `rate_value` and `source` are all frozen at the moment the
-- order committed. Reading the rate live from `business_users` instead would
-- mean that renegotiating a stylist's split silently restates every pay period
-- they have ever worked -- the payout equivalent of converting last quarter's
-- revenue at today's FX rate, which this schema already refuses to do
-- elsewhere (see `orders.fx_rate`).
--
-- No unique constraint on (order_id, business_user_id, menu_item_id): two
-- lines of the same service performed by the same person on one order is a
-- real thing (a double appointment), and each earns separately.

-- AlterTable
--
-- NULL means "not on commission", which is the correct default for every
-- existing member of every existing business -- a restaurant's waiters must
-- not silently start accruing.
ALTER TABLE "business_users" ADD COLUMN "commission_type" TEXT;
ALTER TABLE "business_users" ADD COLUMN "commission_value" DECIMAL(10,2);

-- CreateTable
CREATE TABLE "staff_commissions" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "business_user_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "appointment_id" TEXT,
    "menu_item_id" TEXT,
    "item_name" TEXT NOT NULL,
    "basis_amount" DECIMAL(10,2) NOT NULL,
    "rate_type" TEXT NOT NULL,
    "rate_value" DECIMAL(10,2) NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "earned_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_commissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
--
-- The payout query is "one member, one pay period", and the report query is
-- "everyone, one pay period". Both lead with restaurant_id because every read
-- in this system is tenant-scoped before it is anything else.
CREATE INDEX "staff_commissions_restaurant_id_business_user_id_earned_at_idx"
    ON "staff_commissions"("restaurant_id", "business_user_id", "earned_at");
CREATE INDEX "staff_commissions_restaurant_id_earned_at_idx"
    ON "staff_commissions"("restaurant_id", "earned_at");
CREATE INDEX "staff_commissions_order_id_idx" ON "staff_commissions"("order_id");

-- AddForeignKey
--
-- CASCADE from all three parents. A commission row has no meaning without its
-- order, and a deleted business or membership takes its payout history with
-- it. `menu_item_id` is deliberately NOT a foreign key: the catalog is a JSON
-- blob on `menu_items`, not a row per item, so there is nothing to reference --
-- `item_name` is the snapshot that keeps a payslip readable after a service is
-- renamed or removed.
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_restaurant_id_fkey"
    FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_business_user_id_fkey"
    FOREIGN KEY ("business_user_id") REFERENCES "business_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Guard rails on the two enumerated columns. Cheap, and they stop a typo in a
-- future caller from producing a payout line nobody can interpret.
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_rate_type_check"
    CHECK ("rate_type" IN ('percentage', 'flat'));
ALTER TABLE "staff_commissions" ADD CONSTRAINT "staff_commissions_source_check"
    CHECK ("source" IN ('service', 'staff'));
ALTER TABLE "business_users" ADD CONSTRAINT "business_users_commission_type_check"
    CHECK ("commission_type" IS NULL OR "commission_type" IN ('percentage', 'flat'));
