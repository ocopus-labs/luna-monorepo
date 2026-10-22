-- CX11 "online bookings" (consumer-pages-plan v2 §8, §12.1, §14):
--
-- 1. reservations: the online booking columns. A booking a guest makes on
--    the guest pages is a normal reservation (`source = 'online'`) plus its
--    tracker token, the verified account that made it, the guest's
--    language, the requesting device's abuse hash (for reject-as-spam), the
--    slot as an instant, who cancelled it and when staff marked it spam.
-- 2. business_reviews: a visit review may come from an online booking
--    instead of an order (`reservation_id`), exactly one of the two (CHECK);
--    `order_id` becomes nullable and the source CHECK gains 'booking'.
--
-- Additive only: new nullable columns, a relaxed NOT NULL, new indexes, FKs
-- and CHECKs (added NOT VALID, then validated: no long lock on a big table).
-- The source CHECK is replaced by a wider one (every existing row passes).
-- No row writes.
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

ALTER TABLE "reservations"
  ADD COLUMN IF NOT EXISTS "tracking_token" TEXT,
  ADD COLUMN IF NOT EXISTS "end_customer_id" TEXT,
  ADD COLUMN IF NOT EXISTS "locale" TEXT,
  ADD COLUMN IF NOT EXISTS "device_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "starts_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelled_by" TEXT,
  ADD COLUMN IF NOT EXISTS "spam_at" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "reservations_tracking_token_key" ON "reservations" ("tracking_token");
CREATE INDEX IF NOT EXISTS "reservations_end_customer_id_starts_at_idx" ON "reservations" ("end_customer_id", "starts_at");
CREATE INDEX IF NOT EXISTS "reservations_restaurant_id_source_status_idx" ON "reservations" ("restaurant_id", "source", "status");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservations_end_customer_id_fkey') THEN
    ALTER TABLE "reservations" ADD CONSTRAINT "reservations_end_customer_id_fkey"
      FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_end_customer_id_fkey";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservations_cancelled_by_check') THEN
    ALTER TABLE "reservations" ADD CONSTRAINT "reservations_cancelled_by_check"
      CHECK ("cancelled_by" IS NULL OR "cancelled_by" IN ('guest', 'staff')) NOT VALID;
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_cancelled_by_check";
  END IF;
END $$;

ALTER TABLE "business_reviews" ADD COLUMN IF NOT EXISTS "reservation_id" TEXT;
ALTER TABLE "business_reviews" ALTER COLUMN "order_id" DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "business_reviews_reservation_id_key" ON "business_reviews" ("reservation_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_reservation_id_fkey') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_reservation_id_fkey"
      FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
    ALTER TABLE "business_reviews" VALIDATE CONSTRAINT "business_reviews_reservation_id_fkey";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_visit_check') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_visit_check"
      CHECK (("order_id" IS NULL) <> ("reservation_id" IS NULL)) NOT VALID;
    ALTER TABLE "business_reviews" VALIDATE CONSTRAINT "business_reviews_visit_check";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_source_check_v2') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_source_check_v2"
      CHECK ("source" IN ('tracker', 'account', 'backfill', 'booking')) NOT VALID;
    ALTER TABLE "business_reviews" VALIDATE CONSTRAINT "business_reviews_source_check_v2";
    ALTER TABLE "business_reviews" DROP CONSTRAINT IF EXISTS "business_reviews_source_check";
  END IF;
END $$;
