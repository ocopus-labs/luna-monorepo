-- CX10 "guest notifications" (consumer-pages-plan v2 §10, §12.1, §14):
--
-- 1. guest_push_subscriptions: a guest's browser that turned on order (and
--    booking, review reply) updates. Either an account's browser
--    (end_customer_id) or a browser following one order by its tracking link
--    (order_id + restaurant_id), never both. The endpoint and both keys are
--    sealed with encryptField (AES-256-GCM, `v1:<kid>` envelope); only the
--    SHA-256 of the endpoint is readable, for de-duplication. Postgres treats
--    NULLs as distinct, so the two unique indexes hold one row per browser
--    per account and per order.
-- 2. end_customers.notify_prefs: the account's switches per type and channel
--    (only the ones turned off are stored; `{}` = everything on).
--
-- Additive only: one new table, one new NOT NULL column with a constant
-- default (metadata-only in PG 11+), new indexes, CHECKs and FKs. No drops,
-- no row writes. Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

CREATE TABLE IF NOT EXISTS "guest_push_subscriptions" (
  "id" TEXT NOT NULL,
  "address_hash" TEXT NOT NULL,
  "end_customer_id" TEXT,
  "order_id" TEXT,
  "restaurant_id" TEXT,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "locale" TEXT,
  "device_label" TEXT NOT NULL,
  "failure_count" INTEGER NOT NULL DEFAULT 0,
  "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "guest_push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "guest_push_subscriptions_scope_check"
    CHECK (num_nonnulls("end_customer_id", "order_id") = 1),
  CONSTRAINT "guest_push_subscriptions_order_tenant_check"
    CHECK ("order_id" IS NULL OR "restaurant_id" IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS "guest_push_subscriptions_address_hash_end_customer_id_key"
  ON "guest_push_subscriptions" ("address_hash", "end_customer_id");
CREATE UNIQUE INDEX IF NOT EXISTS "guest_push_subscriptions_address_hash_order_id_key"
  ON "guest_push_subscriptions" ("address_hash", "order_id");
CREATE INDEX IF NOT EXISTS "guest_push_subscriptions_end_customer_id_idx"
  ON "guest_push_subscriptions" ("end_customer_id");
CREATE INDEX IF NOT EXISTS "guest_push_subscriptions_restaurant_id_order_id_idx"
  ON "guest_push_subscriptions" ("restaurant_id", "order_id");
CREATE INDEX IF NOT EXISTS "guest_push_subscriptions_last_used_at_idx"
  ON "guest_push_subscriptions" ("last_used_at");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guest_push_subscriptions_end_customer_id_fkey') THEN
    ALTER TABLE "guest_push_subscriptions" ADD CONSTRAINT "guest_push_subscriptions_end_customer_id_fkey"
      FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guest_push_subscriptions_order_id_fkey') THEN
    ALTER TABLE "guest_push_subscriptions" ADD CONSTRAINT "guest_push_subscriptions_order_id_fkey"
      FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guest_push_subscriptions_restaurant_id_fkey') THEN
    ALTER TABLE "guest_push_subscriptions" ADD CONSTRAINT "guest_push_subscriptions_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "end_customers" ADD COLUMN IF NOT EXISTS "notify_prefs" JSONB NOT NULL DEFAULT '{}';
