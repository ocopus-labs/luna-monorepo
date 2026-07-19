-- Promote per-outlet currency + timezone into real columns, and stamp currency
-- onto money rows at write time.
--
-- Why: `settings` is an untyped JSON blob, so no aggregate query could read
-- either value. Analytics computed day boundaries from *server* local time and
-- the super-admin dashboard summed every tenant's payments into one number
-- labelled USD. Neither is fixable from JSON -- `groupBy` needs a column.
--
-- Currency must be denormalized onto orders/payments rather than joined from
-- restaurants: if an outlet ever switches currency, a join would retroactively
-- relabel all of its historical money. The stamp is the only durable record.

-- 1. Restaurant ---------------------------------------------------------------
ALTER TABLE "restaurants" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE "restaurants" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- Backfill from the JSON blob. NULLIF guards outlets that wrote an empty string.
-- The 'INR' fallback matches the backend's dominant default (schema columns,
-- PDF/Excel exports, public menu); note the *frontend* settings page defaulted
-- to 'USD', which is exactly the drift this column removes.
UPDATE "restaurants"
SET "currency" = COALESCE(NULLIF("settings"->>'currency', ''), 'INR'),
    "timezone" = COALESCE(NULLIF("settings"->>'timezone', ''), 'UTC');

-- 2. Orders -------------------------------------------------------------------
ALTER TABLE "orders" ADD COLUMN "currency" TEXT;
ALTER TABLE "orders" ADD COLUMN "fx_rate" DECIMAL(18, 8);
ALTER TABLE "orders" ADD COLUMN "base_amount" DECIMAL(10, 2);

UPDATE "orders" o
SET "currency" = r."currency"
FROM "restaurants" r
WHERE o."restaurant_id" = r."id";

-- Defensive: any row whose restaurant_id no longer resolves. The FK makes this
-- unreachable today, but leaving a NULL here would fail the NOT NULL below and
-- abort the whole migration mid-way.
UPDATE "orders" SET "currency" = 'INR' WHERE "currency" IS NULL;

ALTER TABLE "orders" ALTER COLUMN "currency" SET DEFAULT 'INR';
ALTER TABLE "orders" ALTER COLUMN "currency" SET NOT NULL;

-- 3. Payments -----------------------------------------------------------------
ALTER TABLE "payments" ADD COLUMN "currency" TEXT;
ALTER TABLE "payments" ADD COLUMN "fx_rate" DECIMAL(18, 8);
ALTER TABLE "payments" ADD COLUMN "base_amount" DECIMAL(10, 2);

UPDATE "payments" p
SET "currency" = r."currency"
FROM "restaurants" r
WHERE p."restaurant_id" = r."id";

UPDATE "payments" SET "currency" = 'INR' WHERE "currency" IS NULL;

ALTER TABLE "payments" ALTER COLUMN "currency" SET DEFAULT 'INR';
ALTER TABLE "payments" ALTER COLUMN "currency" SET NOT NULL;

-- 4. FX pair integrity --------------------------------------------------------
-- fx_rate and base_amount are meaningless apart: a base_amount without the rate
-- that produced it cannot be audited or recomputed. Both NULL (not yet
-- converted) or both set. No rate provider exists yet, so every row is
-- currently the former.
ALTER TABLE "orders" ADD CONSTRAINT "orders_fx_pair_check"
  CHECK (("fx_rate" IS NULL) = ("base_amount" IS NULL));

ALTER TABLE "payments" ADD CONSTRAINT "payments_fx_pair_check"
  CHECK (("fx_rate" IS NULL) = ("base_amount" IS NULL));
