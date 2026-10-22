-- CX8 "reviews core" (consumer-pages-plan v2 §7, §12.1, §14):
--
-- 1. business_reviews: a guest's review of a visit, one per order (stars,
--    optional text, the guest's public/private choice and display name, the
--    owner's reply, hide-with-reason).
-- 2. delivery_feedback: a guest's private delivery rating (thumbs + quick
--    reasons, no text, no person data), one per order.
-- 3. menu_item_reviews: `kind` ('stars' | 'thumbs'), hide-with-reason
--    columns, an order index, and end_customer_id becomes nullable (a guest
--    who wasn't signed in can rate dishes from the tracker). One thumbs row
--    per dish per order (partial unique index).
--
-- Additive only: new tables, new columns (one NOT NULL with a constant
-- default, metadata-only in PG 11+), a relaxed NOT NULL, new indexes and
-- CHECKs. No drops, no row writes. The orders.feedback → business_reviews
-- backfill is NOT here: it is `prisma/scripts/backfill-business-reviews.ts`
-- (idempotent), run separately.
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

CREATE TABLE IF NOT EXISTS "business_reviews" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "end_customer_id" TEXT,
  "rating" INTEGER NOT NULL,
  "text" TEXT,
  "visibility" TEXT NOT NULL DEFAULT 'private',
  "display_name" TEXT,
  "source" TEXT NOT NULL DEFAULT 'tracker',
  "reply" TEXT,
  "replied_at" TIMESTAMP(3),
  "replied_by" TEXT,
  "hidden_at" TIMESTAMP(3),
  "hidden_reason" TEXT,
  "hidden_by" TEXT,
  "edited_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "business_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_reviews_rating_check" CHECK ("rating" BETWEEN 1 AND 5),
  CONSTRAINT "business_reviews_visibility_check" CHECK ("visibility" IN ('public', 'private')),
  CONSTRAINT "business_reviews_source_check" CHECK ("source" IN ('tracker', 'account', 'backfill'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "business_reviews_order_id_key" ON "business_reviews" ("order_id");
CREATE INDEX IF NOT EXISTS "business_reviews_restaurant_id_created_at_idx"
  ON "business_reviews" ("restaurant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "business_reviews_restaurant_id_visibility_hidden_at_idx"
  ON "business_reviews" ("restaurant_id", "visibility", "hidden_at");
CREATE INDEX IF NOT EXISTS "business_reviews_end_customer_id_idx" ON "business_reviews" ("end_customer_id");
CREATE INDEX IF NOT EXISTS "business_reviews_hidden_at_idx" ON "business_reviews" ("hidden_at");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_restaurant_id_fkey') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_order_id_fkey') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_order_id_fkey"
      FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_reviews_end_customer_id_fkey') THEN
    ALTER TABLE "business_reviews" ADD CONSTRAINT "business_reviews_end_customer_id_fkey"
      FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "delivery_feedback" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "delivery_id" TEXT,
  "driver_id" TEXT,
  "thumbs" TEXT NOT NULL,
  "reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "delivery_feedback_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "delivery_feedback_thumbs_check" CHECK ("thumbs" IN ('up', 'down'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "delivery_feedback_order_id_key" ON "delivery_feedback" ("order_id");
CREATE UNIQUE INDEX IF NOT EXISTS "delivery_feedback_delivery_id_key" ON "delivery_feedback" ("delivery_id");
CREATE INDEX IF NOT EXISTS "delivery_feedback_restaurant_id_created_at_idx"
  ON "delivery_feedback" ("restaurant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "delivery_feedback_driver_id_idx" ON "delivery_feedback" ("driver_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_feedback_restaurant_id_fkey') THEN
    ALTER TABLE "delivery_feedback" ADD CONSTRAINT "delivery_feedback_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_feedback_order_id_fkey') THEN
    ALTER TABLE "delivery_feedback" ADD CONSTRAINT "delivery_feedback_order_id_fkey"
      FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_feedback_delivery_id_fkey') THEN
    ALTER TABLE "delivery_feedback" ADD CONSTRAINT "delivery_feedback_delivery_id_fkey"
      FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_feedback_driver_id_fkey') THEN
    ALTER TABLE "delivery_feedback" ADD CONSTRAINT "delivery_feedback_driver_id_fkey"
      FOREIGN KEY ("driver_id") REFERENCES "delivery_drivers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "menu_item_reviews"
  ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'stars',
  ADD COLUMN IF NOT EXISTS "hidden_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hidden_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "hidden_by" TEXT;

ALTER TABLE "menu_item_reviews" ALTER COLUMN "end_customer_id" DROP NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_item_reviews_kind_check') THEN
    ALTER TABLE "menu_item_reviews" ADD CONSTRAINT "menu_item_reviews_kind_check"
      CHECK ("kind" IN ('stars', 'thumbs'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "menu_item_reviews_order_id_idx" ON "menu_item_reviews" ("order_id");
CREATE INDEX IF NOT EXISTS "menu_item_reviews_hidden_at_idx" ON "menu_item_reviews" ("hidden_at");
-- One thumbs rating per dish per order (no rows of that kind exist yet).
CREATE UNIQUE INDEX IF NOT EXISTS "menu_item_reviews_order_item_thumbs_key"
  ON "menu_item_reviews" ("order_id", "menu_item_id") WHERE "kind" = 'thumbs';
