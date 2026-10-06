-- Loyalty + coupon concurrency guards (INF-08 / CUS-10 / CUS-11 / CUS-18 /
-- CUS-22 / CUS-23). Every guard here is a DB-level unique key, so a racing
-- second writer fails with P2002 instead of double-awarding / overselling.

-- 1. Loyalty ledger idempotency key: `earn:<orderId>`, `reverse:<orderId>:…`,
--    `expire:<txId>`. Nullable: manual adjustments and redeems carry none.
ALTER TABLE "loyalty_transactions" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;

-- Backfill the earn key on the OLDEST earn row of each order, so a retried
-- award for an already-awarded order is rejected. Later duplicates (the
-- double-award bug this migration fixes) are left unkeyed for manual review.
UPDATE "loyalty_transactions" t
SET "idempotency_key" = 'earn:' || t."order_id"
FROM (
  SELECT DISTINCT ON ("order_id") "id"
  FROM "loyalty_transactions"
  WHERE "type" = 'earn' AND "order_id" IS NOT NULL
  ORDER BY "order_id", "created_at" ASC, "id" ASC
) first_earn
WHERE t."id" = first_earn."id" AND t."idempotency_key" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "loyalty_transactions_idempotency_key_key"
  ON "loyalty_transactions"("idempotency_key");

-- 2. Coupon redemptions: one coupon per order (anti-stacking / reuse), and a
--    keyed phone hash so guest per-customer limits can be counted.
ALTER TABLE "coupon_redemptions" ADD COLUMN IF NOT EXISTS "customer_key" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "coupon_redemptions_order_id_key"
  ON "coupon_redemptions"("order_id");

CREATE INDEX IF NOT EXISTS "coupon_redemptions_coupon_id_customer_key_idx"
  ON "coupon_redemptions"("coupon_id", "customer_key");

-- 3. Referrals: a customer can be referred at most once per business.
--    (NULLs — pending referrals — do not collide.)
CREATE UNIQUE INDEX IF NOT EXISTS "loyalty_referrals_restaurant_id_referred_customer_id_key"
  ON "loyalty_referrals"("restaurant_id", "referred_customer_id");
