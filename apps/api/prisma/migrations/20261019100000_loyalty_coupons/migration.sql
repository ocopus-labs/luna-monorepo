-- Customers phase B: loyalty and coupons (customers-brief §6.5, §6.6, §6.9).
-- Hand-authored (the dev DB has drift; never `migrate dev` / `reset`).
-- Not applied to staging/prod by the PR that adds it.

-- ── loyalty_transactions ──────────────────────────────────────────────────
ALTER TABLE "loyalty_transactions"
  ADD COLUMN "restaurant_id" TEXT,
  ADD COLUMN "source_type" TEXT;

UPDATE "loyalty_transactions" t
SET "restaurant_id" = a."restaurant_id"
FROM "loyalty_accounts" a
WHERE a."id" = t."loyalty_account_id" AND t."restaurant_id" IS NULL;

ALTER TABLE "loyalty_transactions" ALTER COLUMN "restaurant_id" SET NOT NULL;

UPDATE "loyalty_transactions" SET "source_type" = CASE
  WHEN "idempotency_key" LIKE 'referral:%' THEN 'referral'
  WHEN "type" IN ('earn', 'redeem', 'redeem_release', 'reverse') AND "order_id" IS NOT NULL THEN 'order'
  WHEN "type" = 'adjust' THEN 'manual'
  WHEN "type" = 'expire' THEN 'expiry'
  WHEN "type" IN ('merge_in', 'merge_out') THEN 'merge'
  WHEN "type" = 'erase' THEN 'erase'
  ELSE NULL
END
WHERE "source_type" IS NULL;

CREATE INDEX "loyalty_transactions_restaurant_id_created_at_idx"
  ON "loyalty_transactions" ("restaurant_id", "created_at" DESC);

-- ── loyalty_accounts ──────────────────────────────────────────────────────
ALTER TABLE "loyalty_accounts" ADD COLUMN "last_redeemed_on" DATE;

-- ── loyalty_tiers / promotions: one tier model (D7, BE-CUS-05) ───────────
ALTER TABLE "loyalty_tiers" ALTER COLUMN "multiplier" TYPE DECIMAL(4, 2);
ALTER TABLE "loyalty_promotions" ALTER COLUMN "multiplier" TYPE DECIMAL(4, 2);
-- Data the new constraints would refuse: a 0.00 multiplier earns nothing
-- (treated as x1), and case-duplicate names get a numbered suffix.
UPDATE "loyalty_tiers" SET "multiplier" = 1 WHERE "multiplier" < 0.01;
UPDATE "loyalty_tiers" t
SET "name" = t."name" || ' ' || d.rn
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "restaurant_id", lower("name") ORDER BY "created_at", "id") AS rn
  FROM "loyalty_tiers"
) d
WHERE d."id" = t."id" AND d.rn > 1;
ALTER TABLE "loyalty_tiers"
  ADD CONSTRAINT "loyalty_tiers_multiplier_check" CHECK ("multiplier" >= 0.01 AND "multiplier" <= 10);
CREATE UNIQUE INDEX "loyalty_tiers_restaurant_id_lower_name_key"
  ON "loyalty_tiers" ("restaurant_id", lower("name"));

-- Existing programmes keep their earn rates: the settings-based tiers the
-- old earn path used (thresholds `settings.loyalty.tiers`, multipliers
-- `settings.loyalty.tierMultipliers`, over the old defaults Bronze 0 x1 /
-- Silver 500 x1.25 / Gold 2,000 x1.5 / Platinum 5,000 x2) become rows, for
-- every business with a programme (accounts, settings or the feature) and
-- no tier rows yet. A business that already had custom tier rows keeps them.
-- New programmes are seeded by the API (Silver 0 / Gold 2,000 / Platinum
-- 5,000 at x1, customers-brief Q6).
WITH programmes AS (
  SELECT r."id",
         r."settings" -> 'loyalty' -> 'tierMultipliers' AS m,
         r."settings" -> 'loyalty' -> 'tiers' AS th
  FROM "restaurants" r
  WHERE NOT EXISTS (SELECT 1 FROM "loyalty_tiers" t WHERE t."restaurant_id" = r."id")
    AND (
      EXISTS (SELECT 1 FROM "loyalty_accounts" a WHERE a."restaurant_id" = r."id")
      OR r."settings" ? 'loyalty'
      OR 'loyalty' = ANY (COALESCE(r."enabled_features", ARRAY[]::TEXT[]))
    )
)
INSERT INTO "loyalty_tiers" ("id", "restaurant_id", "name", "min_points", "multiplier", "sort_order", "created_at", "updated_at")
SELECT gen_random_uuid()::TEXT, p."id", s.name, s.min_points,
       LEAST(10, GREATEST(0.01, s.mult)), s.sort_order, NOW(), NOW()
FROM programmes p
CROSS JOIN LATERAL (VALUES
  ('Bronze',   0,
     COALESCE(NULLIF(p.m ->> 'bronze', '')::NUMERIC, 1.00), 0),
  ('Silver',   COALESCE(NULLIF(p.th ->> 'silver', '')::NUMERIC::INT, 500),
     COALESCE(NULLIF(p.m ->> 'silver', '')::NUMERIC, 1.25), 1),
  ('Gold',     COALESCE(NULLIF(p.th ->> 'gold', '')::NUMERIC::INT, 2000),
     COALESCE(NULLIF(p.m ->> 'gold', '')::NUMERIC, 1.50), 2),
  ('Platinum', COALESCE(NULLIF(p.th ->> 'platinum', '')::NUMERIC::INT, 5000),
     COALESCE(NULLIF(p.m ->> 'platinum', '')::NUMERIC, 2.00), 3)
) AS s(name, min_points, mult, sort_order);

-- Every account gets the highest tier its lifetime points qualify for, or
-- the tier its old name pointed at when that is higher (tiers never go down).
UPDATE "loyalty_accounts" a
SET "tier_id" = pick."id"
FROM (
  SELECT DISTINCT ON (a2."id") a2."id" AS account_id, t."id"
  FROM "loyalty_accounts" a2
  JOIN "loyalty_tiers" t ON t."restaurant_id" = a2."restaurant_id"
  WHERE t."min_points" <= a2."lifetime_points" OR lower(t."name") = lower(a2."tier")
  ORDER BY a2."id", t."min_points" DESC
) pick
WHERE pick.account_id = a."id"
  AND (a."tier_id" IS NULL OR a."tier_id" <> pick."id")
  AND NOT EXISTS (
    SELECT 1 FROM "loyalty_tiers" cur
    WHERE cur."id" = a."tier_id"
      AND cur."min_points" >= (SELECT t2."min_points" FROM "loyalty_tiers" t2 WHERE t2."id" = pick."id")
  );

-- ── coupons: money as numeric(12,2) (BE-CUS-44), archive, channels ───────
ALTER TABLE "coupons"
  ALTER COLUMN "discount_value" TYPE DECIMAL(12, 2) USING round("discount_value"::NUMERIC, 2),
  ALTER COLUMN "max_discount" TYPE DECIMAL(12, 2) USING round("max_discount"::NUMERIC, 2),
  ALTER COLUMN "min_order_value" TYPE DECIMAL(12, 2) USING round("min_order_value"::NUMERIC, 2),
  ADD COLUMN "archived_at" TIMESTAMP(3),
  ADD COLUMN "channels" TEXT[] NOT NULL DEFAULT ARRAY['pos', 'qr', 'online']::TEXT[],
  ADD COLUMN "requires_customer" BOOLEAN NOT NULL DEFAULT false;

UPDATE "coupons" SET "requires_customer" = true
WHERE "per_customer_limit" IS NOT NULL OR "first_order_only" = true;

-- ── coupon_redemptions ────────────────────────────────────────────────────
ALTER TABLE "coupon_redemptions"
  ALTER COLUMN "discount_amount" TYPE DECIMAL(12, 2) USING round("discount_amount"::NUMERIC, 2),
  ADD COLUMN "customer_id" TEXT,
  ADD COLUMN "released_at" TIMESTAMP(3),
  ADD COLUMN "release_reason" TEXT;

-- The order's customer, for POS per-customer limits and the redemptions list.
UPDATE "coupon_redemptions" cr
SET "customer_id" = o."customer_id"
FROM "orders" o
WHERE o."id" = cr."order_id" AND o."restaurant_id" = cr."restaurant_id"
  AND cr."customer_id" IS NULL AND o."customer_id" IS NOT NULL;

ALTER TABLE "coupon_redemptions"
  ADD CONSTRAINT "coupon_redemptions_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- History survives a coupon delete attempt (BE-CUS-31): RESTRICT, not CASCADE.
ALTER TABLE "coupon_redemptions" DROP CONSTRAINT "coupon_redemptions_coupon_id_fkey";
ALTER TABLE "coupon_redemptions"
  ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey"
  FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One LIVE coupon per order; a released one can be replaced.
DROP INDEX "coupon_redemptions_order_id_key";
CREATE INDEX "coupon_redemptions_order_id_idx" ON "coupon_redemptions" ("order_id");
CREATE UNIQUE INDEX "coupon_redemptions_order_id_live_key"
  ON "coupon_redemptions" ("order_id") WHERE "released_at" IS NULL;
CREATE INDEX "coupon_redemptions_restaurant_id_customer_id_idx"
  ON "coupon_redemptions" ("restaurant_id", "customer_id");

-- ── feature flag (D12): businesses that already use coupons keep them ────
UPDATE "restaurants"
SET "enabled_features" = array_append(COALESCE("enabled_features", ARRAY[]::TEXT[]), 'coupons')
WHERE NOT ('coupons' = ANY (COALESCE("enabled_features", ARRAY[]::TEXT[])))
  AND EXISTS (SELECT 1 FROM "coupons" c WHERE c."restaurant_id" = "restaurants"."id");
