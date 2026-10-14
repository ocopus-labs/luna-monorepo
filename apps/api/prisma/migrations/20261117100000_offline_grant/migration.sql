-- OFF-02b (offline-write-brief §6, §14 BE-TAURI-04): the offline grant.
-- Additive only; no rows are backfilled. The offline settings themselves live
-- in restaurants.settings.offline (section `offline`, versioned like every
-- other section), so the existing settings trigger already puts their changes
-- in the change feed; no column is added for them.

-- device_pin_users: THAT a person set a device PIN on a shared device, never
-- the PIN or anything derived from it (the Argon2id verifier stays in the
-- device's SQLCipher store). Only people listed here appear in the device's
-- grant. Tenant-scoped by restaurant_id (the device's business at set time).
CREATE TABLE IF NOT EXISTS "device_pin_users" (
    "device_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "set_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "device_pin_users_pkey" PRIMARY KEY ("device_id", "user_id")
);
CREATE INDEX IF NOT EXISTS "device_pin_users_restaurant_id_user_id_idx" ON "device_pin_users"("restaurant_id", "user_id");
DO $$ BEGIN
  ALTER TABLE "device_pin_users" ADD CONSTRAINT "device_pin_users_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "device_pin_users" ADD CONSTRAINT "device_pin_users_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "device_pin_users" ADD CONSTRAINT "device_pin_users_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- offline_grants: every grant issued (id = the signed `jti`), with the exact
-- claims that were signed, so the sync endpoint (OFF-03a) can check that a
-- command's grantId was issued to that device and re-check its caps. The
-- claims hold staff display names, roles, caps and limits only: no email,
-- phone, customer data, money totals or secrets. Kept 30 days past expiry
-- (OFFLINE_GRANT_RETENTION_DAYS, nightly sweep).
CREATE TABLE IF NOT EXISTS "offline_grants" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "issued_to" TEXT NOT NULL,
    "kid" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "claims" JSONB NOT NULL,
    CONSTRAINT "offline_grants_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "offline_grants_restaurant_id_device_id_issued_at_idx" ON "offline_grants"("restaurant_id", "device_id", "issued_at");
CREATE INDEX IF NOT EXISTS "offline_grants_expires_at_idx" ON "offline_grants"("expires_at");
DO $$ BEGIN
  ALTER TABLE "offline_grants" ADD CONSTRAINT "offline_grants_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "offline_grants" ADD CONSTRAINT "offline_grants_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
