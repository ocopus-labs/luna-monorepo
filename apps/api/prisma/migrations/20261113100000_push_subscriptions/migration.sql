-- Push notifications, all channels (PUSH-01′: pwa-brief §6.4 amended by
-- native-apps-brief §6.2, D-N5; NAT-02).
--
-- `push_subscriptions`: one row per push address. A browser profile
--   (`webpush`: endpoint + p256dh + auth) or a native app install (`fcm`:
--   an FCM registration token; `apns`: an APNs device token). Belongs to the
--   signed-in user. `address_hash` = hex SHA-256 of the endpoint or token,
--   unique: lookup, dedupe and the transfer rule (a browser that signs in as
--   someone else moves to them). Secrets at rest (D-B12): `endpoint`, `auth`
--   and `token_ciphertext` hold `encryptField` ciphertext; `p256dh` is a
--   public key and stays plain. `device_id` links a native install to its
--   TAURI-03 `devices` row (null for browsers).
-- `push_subscription_businesses`: per-business preferences on one device
--   (enabled, per-event toggles, quiet hours in the business timezone).
--   Tenant-scoped by restaurant_id. A row exists only for a business the
--   user turned on for that device.
-- `orders.accepted_by_id`: who accepted a QR/online order (PUSH-05), so
--   "Order ready" (E3) reaches the acceptor of a QR order.
--
-- FKs are SQL-only (the Prisma models carry no relation fields to the shared
-- User, Restaurant, Device and Order models); they are listed in
-- prisma/schema-drift-allowlist.sql. Prisma doesn't diff CHECKs.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). Additive only.
-- NOT applied to staging/prod from this branch.

BEGIN;

CREATE TABLE "push_subscriptions" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'webpush',
  "address_hash" TEXT NOT NULL,
  "endpoint" TEXT,
  "p256dh" TEXT,
  "auth" TEXT,
  "token_ciphertext" TEXT,
  "app_version" TEXT,
  "device_id" TEXT,
  "expiration_time" TIMESTAMP(3),
  "device_label" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "browser" TEXT,
  "standalone" BOOLEAN NOT NULL DEFAULT false,
  "last_success_at" TIMESTAMP(3),
  "last_failure_at" TIMESTAMP(3),
  "failure_count" INTEGER NOT NULL DEFAULT 0,
  "disabled_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "push_subscriptions_channel_check"
    CHECK ("channel" IN ('webpush', 'fcm', 'apns')),
  CONSTRAINT "push_subscriptions_platform_check"
    CHECK ("platform" IN ('android', 'ios', 'ipados', 'macos', 'windows', 'linux', 'chromeos', 'other')),
  CONSTRAINT "push_subscriptions_browser_check"
    CHECK ("browser" IS NULL OR "browser" IN ('chrome', 'edge', 'firefox', 'safari', 'samsung', 'other')),
  CONSTRAINT "push_subscriptions_label_check"
    CHECK (char_length("device_label") BETWEEN 1 AND 60),
  -- webpush rows carry the endpoint and keys; native rows only the token.
  CONSTRAINT "push_subscriptions_channel_shape_check" CHECK (
    ("channel" = 'webpush' AND "endpoint" IS NOT NULL AND "p256dh" IS NOT NULL
       AND "auth" IS NOT NULL AND "browser" IS NOT NULL AND "token_ciphertext" IS NULL)
    OR
    ("channel" IN ('fcm', 'apns') AND "token_ciphertext" IS NOT NULL
       AND "endpoint" IS NULL AND "p256dh" IS NULL AND "auth" IS NULL)
  )
);

CREATE UNIQUE INDEX "push_subscriptions_address_hash_key"
  ON "push_subscriptions"("address_hash");
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions"("user_id");
CREATE INDEX "push_subscriptions_device_id_idx" ON "push_subscriptions"("device_id");

ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "push_subscription_businesses" (
  "subscription_id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "events" JSONB NOT NULL DEFAULT '{}',
  "quiet_start" TEXT,
  "quiet_end" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "push_subscription_businesses_pkey" PRIMARY KEY ("subscription_id", "restaurant_id"),
  CONSTRAINT "push_subscription_businesses_quiet_pair_check"
    CHECK (("quiet_start" IS NULL) = ("quiet_end" IS NULL)),
  CONSTRAINT "push_subscription_businesses_quiet_format_check" CHECK (
    "quiet_start" IS NULL OR (
      "quiet_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND "quiet_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    )
  )
);

CREATE INDEX "push_subscription_businesses_restaurant_id_idx"
  ON "push_subscription_businesses"("restaurant_id");

ALTER TABLE "push_subscription_businesses" ADD CONSTRAINT "push_subscription_businesses_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "push_subscriptions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "push_subscription_businesses" ADD CONSTRAINT "push_subscription_businesses_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "orders" ADD COLUMN "accepted_by_id" TEXT;
ALTER TABLE "orders" ADD CONSTRAINT "orders_accepted_by_id_fkey"
  FOREIGN KEY ("accepted_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
