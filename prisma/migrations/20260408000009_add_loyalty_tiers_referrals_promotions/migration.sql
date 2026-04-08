-- AlterTable: Add tierId and pointsExpireAt to loyalty_accounts
ALTER TABLE "loyalty_accounts" ADD COLUMN "tier_id" TEXT;
ALTER TABLE "loyalty_accounts" ADD COLUMN "points_expire_at" TIMESTAMP(3);

-- AlterTable: Add expiresAt and expired to loyalty_transactions
ALTER TABLE "loyalty_transactions" ADD COLUMN "expires_at" TIMESTAMP(3);
ALTER TABLE "loyalty_transactions" ADD COLUMN "expired" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable: loyalty_tiers
CREATE TABLE "loyalty_tiers" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "min_points" INTEGER NOT NULL,
    "multiplier" DECIMAL(3,2) NOT NULL DEFAULT 1,
    "perks" JSONB,
    "color" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loyalty_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable: loyalty_referrals
CREATE TABLE "loyalty_referrals" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "referrer_id" TEXT NOT NULL,
    "referred_customer_id" TEXT,
    "referral_code" TEXT NOT NULL,
    "reward_points" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable: loyalty_promotions
CREATE TABLE "loyalty_promotions" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "conditions" JSONB,
    "bonus_points" INTEGER,
    "multiplier" DECIMAL(3,2),
    "start_date" TIMESTAMP(3) NOT NULL,
    "end_date" TIMESTAMP(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loyalty_promotions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "loyalty_tiers_restaurant_id_sort_order_idx" ON "loyalty_tiers"("restaurant_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_referrals_referral_code_key" ON "loyalty_referrals"("referral_code");
CREATE INDEX "loyalty_referrals_restaurant_id_idx" ON "loyalty_referrals"("restaurant_id");
CREATE INDEX "loyalty_referrals_referral_code_idx" ON "loyalty_referrals"("referral_code");

-- CreateIndex
CREATE INDEX "loyalty_promotions_restaurant_id_active_idx" ON "loyalty_promotions"("restaurant_id", "active");

-- CreateIndex: expired transactions lookup
CREATE INDEX "loyalty_transactions_expired_expires_at_idx" ON "loyalty_transactions"("expired", "expires_at");

-- AddForeignKey
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "loyalty_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_tiers" ADD CONSTRAINT "loyalty_tiers_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_referrals" ADD CONSTRAINT "loyalty_referrals_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "loyalty_referrals" ADD CONSTRAINT "loyalty_referrals_referrer_id_fkey" FOREIGN KEY ("referrer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_referrals" ADD CONSTRAINT "loyalty_referrals_referred_customer_id_fkey" FOREIGN KEY ("referred_customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_promotions" ADD CONSTRAINT "loyalty_promotions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
