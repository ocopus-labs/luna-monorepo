-- CX5 "delivery core" (consumer-pages-plan v2 §12.1, delivery-brief BE-DLV-08):
--
-- 1. delivery_bands: distance bands from the outlet's pin ("up to N km: fee,
--    minimum order, +minutes"). Replacing the list deactivates old rows.
-- 2. deliveries: when it ended (tracking-link expiry, BE-DLV-08), the failed
--    reason, the rider link (SHA-256 of the token, unique) and its expiry,
--    the rider's latest shared point (cleared at the end), the matched band,
--    the GST on the fee (plan §4.13) and the arrival window.
--
-- Additive only: new table, new nullable columns, one NOT NULL column with a
-- constant default (metadata-only in PG 11+), new indexes. No drops, no row
-- writes. Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

CREATE TABLE IF NOT EXISTS "delivery_bands" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "max_km" DECIMAL(5,2) NOT NULL,
  "fee" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "min_order" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "extra_minutes" INTEGER NOT NULL DEFAULT 0,
  "sort" INTEGER NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "delivery_bands_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "delivery_bands_max_km_check" CHECK ("max_km" > 0 AND "max_km" <= 50),
  CONSTRAINT "delivery_bands_fee_check" CHECK ("fee" >= 0),
  CONSTRAINT "delivery_bands_min_order_check" CHECK ("min_order" >= 0),
  CONSTRAINT "delivery_bands_extra_minutes_check" CHECK ("extra_minutes" >= 0 AND "extra_minutes" <= 600)
);

CREATE INDEX IF NOT EXISTS "delivery_bands_restaurant_id_sort_idx"
  ON "delivery_bands" ("restaurant_id", "sort");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_bands_restaurant_id_fkey') THEN
    ALTER TABLE "delivery_bands" ADD CONSTRAINT "delivery_bands_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "deliveries"
  ADD COLUMN IF NOT EXISTS "ended_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "failed_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "rider_token" TEXT,
  ADD COLUMN IF NOT EXISTS "rider_token_expires_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rider_lat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "rider_lng" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "rider_located_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "band_id" TEXT,
  ADD COLUMN IF NOT EXISTS "fee_tax" DECIMAL(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "eta_from" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "eta_to" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "deliveries_rider_token_key" ON "deliveries" ("rider_token");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deliveries_band_id_fkey') THEN
    ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_band_id_fkey"
      FOREIGN KEY ("band_id") REFERENCES "delivery_bands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
