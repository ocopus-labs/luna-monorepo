-- Device registry and pairing (TAURI-03: tauri-offline-brief §3.3, §5.1
-- BE-TAURI-02/03, §5.2, §5.4; native-apps-brief §7.1).
--
-- `devices`: a registered desktop (Tauri) or mobile (Capacitor) app install.
--   `shared` devices are paired to one business (restaurant_id) by a MANAGER+
--   with a pairing code and opened in a mode (counter, captain, kitchen).
--   `personal` devices enrol on their owner's sign-in and belong to the user
--   (user_id), not to a business. No PII. Revoked, never deleted.
-- `device_pairing_codes`: short-lived (10 min), single-use codes; only the
--   SHA-256 of the code is stored.
-- `session."deviceId"`: the device a Better Auth session was signed in on.
--   Bearer tokens are honoured only for such sessions, with the device's
--   signature. Revoking the device deletes them (the FK also cascades).
--
-- FKs are SQL-only (the Prisma models carry no relation fields, so the shared
-- Restaurant, User and Session models stay untouched); they are listed in
-- prisma/schema-drift-allowlist.sql, as are the CHECK constraints' absence
-- from the Prisma schema (Prisma doesn't diff CHECKs).
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

CREATE TABLE "devices" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT,
  "user_id" TEXT,
  "kind" TEXT NOT NULL,
  "mode" TEXT,
  "name" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "public_key" TEXT NOT NULL,
  "key_algorithm" TEXT NOT NULL,
  "app_version" TEXT,
  "series_code" CHAR(2),
  "is_hub" BOOLEAN NOT NULL DEFAULT false,
  "last_seen_at" TIMESTAMP(3),
  "registered_by" TEXT NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "revoked_by" TEXT,
  "wipe_requested_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "devices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "devices_kind_check" CHECK ("kind" IN ('shared', 'personal')),
  CONSTRAINT "devices_mode_check"
    CHECK ("mode" IS NULL OR "mode" IN ('counter', 'captain', 'kitchen')),
  CONSTRAINT "devices_platform_check"
    CHECK ("platform" IN ('windows', 'macos', 'linux', 'android', 'ios')),
  CONSTRAINT "devices_key_algorithm_check"
    CHECK ("key_algorithm" IN ('ed25519', 'p256')),
  -- A shared device belongs to a business and has a mode; a personal one
  -- belongs to a user and to no business.
  CONSTRAINT "devices_owner_check" CHECK (
    ("kind" = 'shared' AND "restaurant_id" IS NOT NULL AND "mode" IS NOT NULL)
    OR ("kind" = 'personal' AND "user_id" IS NOT NULL AND "restaurant_id" IS NULL AND "mode" IS NULL)
  )
);

CREATE UNIQUE INDEX "devices_restaurant_id_series_code_key"
  ON "devices"("restaurant_id", "series_code");
CREATE INDEX "devices_restaurant_id_revoked_at_idx"
  ON "devices"("restaurant_id", "revoked_at");
CREATE INDEX "devices_user_id_revoked_at_idx"
  ON "devices"("user_id", "revoked_at");

ALTER TABLE "devices" ADD CONSTRAINT "devices_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "device_pairing_codes" (
  "id" TEXT NOT NULL,
  "code_hash" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "name" TEXT,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "used_at" TIMESTAMP(3),
  "device_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "device_pairing_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "device_pairing_codes_mode_check"
    CHECK ("mode" IN ('counter', 'captain', 'kitchen'))
);

CREATE UNIQUE INDEX "device_pairing_codes_code_hash_key"
  ON "device_pairing_codes"("code_hash");
CREATE INDEX "device_pairing_codes_restaurant_id_expires_at_idx"
  ON "device_pairing_codes"("restaurant_id", "expires_at");

ALTER TABLE "device_pairing_codes" ADD CONSTRAINT "device_pairing_codes_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "session" ADD COLUMN "deviceId" TEXT;
CREATE INDEX "session_deviceId_idx" ON "session"("deviceId");
ALTER TABLE "session" ADD CONSTRAINT "session_deviceId_fkey"
  FOREIGN KEY ("deviceId") REFERENCES "devices"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
