-- BE-POS-03 (decision 2026-10-06, Manager PIN at the till): a manager approves
-- a discount above the STAFF cap by entering their PIN on the cashier's
-- device; the server issues a short-lived, single-use approval token.
--
-- `manager_pins`: one hashed PIN (scrypt) per business membership, with the
-- failed-attempt counter and lockout. Kept out of `business_users` so no
-- member read can ever return the hash.
CREATE TABLE IF NOT EXISTS "manager_pins" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "business_user_id" TEXT NOT NULL,
    "pin_hash" TEXT NOT NULL,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "manager_pins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "manager_pins_business_user_id_key" ON "manager_pins"("business_user_id");
CREATE INDEX IF NOT EXISTS "manager_pins_restaurant_id_idx" ON "manager_pins"("restaurant_id");
DO $$ BEGIN
  ALTER TABLE "manager_pins" ADD CONSTRAINT "manager_pins_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "manager_pins" ADD CONSTRAINT "manager_pins_business_user_id_fkey" FOREIGN KEY ("business_user_id") REFERENCES "business_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- `manager_approvals`: one row per issued token (only its SHA-256 is stored),
-- bound to the business, the approving manager, the requesting cashier and the
-- exact discount; `used_at` makes it single-use.
CREATE TABLE IF NOT EXISTS "manager_approvals" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "approver_member_id" TEXT NOT NULL,
    "approver_user_id" TEXT NOT NULL,
    "requested_by_user_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "discount_type" TEXT NOT NULL,
    "discount_value" DECIMAL(10,2) NOT NULL,
    "order_id" TEXT,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "used_on_order_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "manager_approvals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "manager_approvals_token_hash_key" ON "manager_approvals"("token_hash");
CREATE INDEX IF NOT EXISTS "manager_approvals_restaurant_id_created_at_idx" ON "manager_approvals"("restaurant_id", "created_at");
DO $$ BEGIN
  ALTER TABLE "manager_approvals" ADD CONSTRAINT "manager_approvals_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
