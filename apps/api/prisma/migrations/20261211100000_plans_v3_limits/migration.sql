-- Pricing v3 P2: per-plan device and campaign-email limits and included
-- message credits (additive). `max_locations` is deprecated and read by
-- nothing; it gets a default so new rows needn't name it, and is dropped in a
-- later migration (the dev DB takes additive DDL only).
ALTER TABLE "subscription_plans" ADD COLUMN IF NOT EXISTS "max_devices" INTEGER NOT NULL DEFAULT -1;
ALTER TABLE "subscription_plans" ADD COLUMN IF NOT EXISTS "campaign_emails_per_period" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "subscription_plans" ADD COLUMN IF NOT EXISTS "included_credits_paise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "subscription_plans" ALTER COLUMN "max_locations" SET DEFAULT -1;
