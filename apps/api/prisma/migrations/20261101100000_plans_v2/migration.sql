-- Plans v2 (pricing-research/RECOMMENDATION.md, approved 2026-10-11).
--
-- The ladder, per business per month, prices EXCLUDING 18% GST; yearly is
-- 10 x monthly and display-only until yearly checkout ships (D10):
--
--   free        Rs 0      300 bills/month, 2 users, 2 module picks
--   starter     Rs 299    / 2,990 yearly
--   growth      Rs 699    / 6,990 yearly
--   pro         Rs 1,199  / 11,990 yearly, 1,000 assistant messages (trial 150)
--   enterprise  custom ("Contact us"), no self-serve price, 5,000 messages
--               (trial 150: the assistant phase B default for every trial)
--
-- 1. The assistant allowance columns, in the shape of assistant phase B
--    (`20261031100000_assistant_allowance`, feat/assistant-allowance-api).
--    IF NOT EXISTS: that migration may or may not have run first.
-- 2. The v1 rows (free / pro / enterprise and any `-vN` versions) are
--    RETIRED, never deleted: slug and name get a `-v1` / `_V1` suffix, status
--    `archived`, not public. Their ids, Dodo products and every foreign key
--    (subscriptions, pending plans, MRR events) stay as they are, so history
--    and gateway webhooks keep resolving. Tiers still resolve: a `-vN` slug
--    has its family's tier (`planSlugToTier`).
-- 3. The v2 rows take the canonical slugs, so `free` (the Free plan lookup)
--    and `pro` (BILLING_TRIAL_PLAN_SLUG) point at the new ladder, and each
--    new row `supersedes` the row it replaces (D22).
--
-- Gateway products are deliberately NULL: no Dodo product is created for the
-- new plans (Razorpay is next), so they are not purchasable and the billing
-- page says upgrades open soon. Subscriptions are moved by
-- `apps/api/scripts/migrate-plans-v2.ts` (dry run by default), not here.
--
-- Idempotent: a second run finds `starter` and changes nothing.
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- 1. Assistant allowance columns ---------------------------------------------
ALTER TABLE "subscription_plans"
  ADD COLUMN IF NOT EXISTS "ai_messages_per_period" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "ai_trial_messages" INTEGER NOT NULL DEFAULT 0;

DO $$
DECLARE
  fam TEXT;
  old_id TEXT;
  next_version INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM "subscription_plans" WHERE "slug" = 'starter') THEN
    RAISE NOTICE 'plans v2 already present; nothing to do';
    RETURN;
  END IF;

  -- 2. Retire the v1 rows ------------------------------------------------------
  CREATE TEMP TABLE plans_v2_retired (fam TEXT PRIMARY KEY, old_id TEXT, next_version INTEGER) ON COMMIT DROP;
  FOREACH fam IN ARRAY ARRAY['free', 'pro', 'enterprise'] LOOP
    SELECT "id" INTO old_id FROM "subscription_plans" WHERE "slug" = fam;
    SELECT COALESCE(MAX("version"), 0) + 1 INTO next_version
      FROM "subscription_plans"
      WHERE "slug" = fam OR "slug" LIKE fam || '-v%';
    INSERT INTO plans_v2_retired VALUES (fam, old_id, next_version);

    UPDATE "subscription_plans"
      SET "slug" = fam || '-v1',
          "name" = upper(fam) || '_V1',
          "status" = 'archived',
          "is_public" = false,
          "updated_at" = CURRENT_TIMESTAMP
      WHERE "slug" = fam;
    UPDATE "subscription_plans"
      SET "status" = 'archived', "is_public" = false, "updated_at" = CURRENT_TIMESTAMP
      WHERE "slug" LIKE fam || '-v%' AND "slug" <> fam || '-v1';
  END LOOP;

  -- 3. The v2 ladder -----------------------------------------------------------
  INSERT INTO "subscription_plans" (
    "id", "name", "slug", "display_name", "description",
    "price_monthly", "price_yearly", "currency", "dodo_product_id",
    "max_locations", "max_team_members", "max_orders_per_month",
    "ai_messages_per_period", "ai_trial_messages",
    "features", "is_public", "sort_order", "status",
    "version", "supersedes_plan_id", "created_at", "updated_at"
  )
  SELECT gen_random_uuid()::text, v.name, v.slug, v.display_name, v.description,
         v.price_monthly, v.price_yearly, 'INR', NULL,
         v.max_locations, v.max_team_members, v.max_orders,
         v.ai_messages, v.ai_trial,
         v.features::jsonb, true, v.sort_order, 'active',
         COALESCE(r.next_version, 1), r.old_id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM (VALUES
    ('FREE', 'free', 'Free', 'Billing, KOT, tables and menu for one outlet',
       0.00, NULL::numeric, 1, 2, 300, 0, 0,
       '{"kitchenDisplay":false,"analytics":"basic","inventory":false,"expenses":false,"api":false,"whiteLabel":false}', 0),
    ('STARTER', 'starter', 'Starter', 'QR ordering, coupons, expenses and reservations',
       299.00, 2990.00, -1, -1, -1, 0, 0,
       '{"kitchenDisplay":false,"analytics":"basic","inventory":false,"expenses":true,"api":false,"whiteLabel":false}', 1),
    ('GROWTH', 'growth', 'Growth', 'Kitchen display, inventory, loyalty and full analytics',
       699.00, 6990.00, -1, -1, -1, 0, 0,
       '{"kitchenDisplay":true,"analytics":"advanced","inventory":true,"expenses":true,"api":false,"whiteLabel":false}', 2),
    ('PRO', 'pro', 'Pro', 'Email campaigns and the assistant',
       1199.00, 11990.00, -1, -1, -1, 1000, 150,
       '{"kitchenDisplay":true,"analytics":"advanced","inventory":true,"expenses":true,"api":false,"whiteLabel":false}', 3),
    ('ENTERPRISE', 'enterprise', 'Enterprise', 'API access, white label and franchises',
       0.00, NULL::numeric, -1, -1, -1, 5000, 150,
       '{"kitchenDisplay":true,"analytics":"advanced","inventory":true,"expenses":true,"api":true,"whiteLabel":true}', 4)
  ) AS v(name, slug, display_name, description, price_monthly, price_yearly,
         max_locations, max_team_members, max_orders, ai_messages, ai_trial,
         features, sort_order)
  LEFT JOIN plans_v2_retired r ON r.fam = v.slug;
END $$;

-- 4. Retired Pro / Enterprise rows keep the assistant allowance of their
--    tier: gateway-billed subscribers stay on them until the gateway moves.
--    Only rows still at the column default are touched (idempotent).
UPDATE "subscription_plans"
  SET "ai_messages_per_period" = 1000, "ai_trial_messages" = 150, "updated_at" = CURRENT_TIMESTAMP
  WHERE "slug" LIKE 'pro-v%' AND "status" = 'archived' AND "ai_messages_per_period" = 0;
UPDATE "subscription_plans"
  SET "ai_messages_per_period" = 5000, "ai_trial_messages" = 150, "updated_at" = CURRENT_TIMESTAMP
  WHERE "slug" LIKE 'enterprise-v%' AND "status" = 'archived' AND "ai_messages_per_period" = 0;

COMMIT;
