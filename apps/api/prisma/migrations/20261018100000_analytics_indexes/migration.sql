-- Analytics phase A (analytics-brief §7.3, BE-ANA-01, -17). Hand-authored
-- (the dev DB has drift; never `migrate dev` / `reset`). Not applied to
-- staging/prod by the PR that adds it.

-- ── refunds: credit notes of a window ────────────────────────────────────
-- `salesFigures` reads completed refunds by `refunded_at` per business
-- (credit notes reduce the period they were made in). Until now only
-- `(restaurant_id)` and `(refunded_at)` existed separately.
CREATE INDEX IF NOT EXISTS "refunds_restaurant_id_status_refunded_at_idx"
  ON "refunds"("restaurant_id", "status", "refunded_at");

-- ── analytics is a core feature (BE-ANA-17) ──────────────────────────────
-- `analytics` moved into every business type's `coreFeatures`. `can()` and
-- the feature guard still read the enabled list for core slugs, so every
-- business that lacks it gets it. Idempotent: a business that already has it
-- is untouched.
-- A NULL list (the column is nullable) gets one too.
UPDATE "restaurants"
SET "enabled_features" = array_append(COALESCE("enabled_features", '{}'), 'analytics')
WHERE "enabled_features" IS NULL
   OR NOT ('analytics' = ANY("enabled_features"));

-- The `refunds` index above is a plain CREATE INDEX: it holds a write lock on
-- `refunds` while it builds (seconds at current sizes). Run it in a quiet
-- window, or create it CONCURRENTLY by hand first (then this is a no-op).
