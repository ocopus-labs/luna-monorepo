-- Pricing v3 P2: per-business feature grants (grandfather / comp / addon).
-- `slug` is a registry slug or `tier:<TIER>`. Additive only.
CREATE TABLE IF NOT EXISTS "business_feature_grants" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "ended_by" TEXT,
    CONSTRAINT "business_feature_grants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "business_feature_grants_source_check"
      CHECK ("source" IN ('grandfather', 'comp', 'addon')),
    CONSTRAINT "business_feature_grants_end_reason_check"
      CHECK ("end_reason" IS NULL OR "end_reason" IN ('revoked', 'expired'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "business_feature_grants_restaurant_id_slug_source_key"
  ON "business_feature_grants"("restaurant_id", "slug", "source");
CREATE INDEX IF NOT EXISTS "business_feature_grants_restaurant_id_idx"
  ON "business_feature_grants"("restaurant_id");
CREATE INDEX IF NOT EXISTS "business_feature_grants_expires_at_idx"
  ON "business_feature_grants"("expires_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'business_feature_grants_restaurant_id_fkey'
  ) THEN
    ALTER TABLE "business_feature_grants"
      ADD CONSTRAINT "business_feature_grants_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
