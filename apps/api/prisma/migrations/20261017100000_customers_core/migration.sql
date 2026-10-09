-- Customers phase A (customers-brief §6.1-6.4, §6.9 A). Hand-authored;
-- re-runnable (IF [NOT] EXISTS everywhere, constraints guarded).
--
-- NOT applied to staging/prod by the PR. The phone_index backfill is a script
-- (prisma/scripts/backfill-customer-phone-index.ts), not SQL, because it needs
-- the encryption keys; NOT NULL on phone_index is a later migration once the
-- backfill report is clean. No consent backfill: legacy customers have none (D4).

-- 1. customers -------------------------------------------------------------

-- The unique over `phone` is over AES-GCM ciphertext with a random IV, so it
-- never matched two encryptions of one number, and it made owner erasure
-- abort (BE-CUS-13/14). Dedup is (restaurant_id, phone_index) only.
DROP INDEX IF EXISTS "customers_restaurant_id_phone_key";
DROP INDEX IF EXISTS "customers_restaurant_id_phone_idx";

ALTER TABLE "customers"
  ADD COLUMN IF NOT EXISTS "phone_last4" TEXT,
  ADD COLUMN IF NOT EXISTS "phone_needs_review" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "merged_into_id" TEXT,
  ADD COLUMN IF NOT EXISTS "erased_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "erased_by" TEXT;

DO $$ BEGIN
  ALTER TABLE "customers" ADD CONSTRAINT "customers_status_check"
    CHECK ("status" IN ('active', 'inactive', 'erased', 'merged'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "customers" ADD CONSTRAINT "customers_merged_into_id_fkey"
    FOREIGN KEY ("merged_into_id") REFERENCES "customers"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Target for the composite FKs below (a consent row can only point at a
-- customer of the same business).
CREATE UNIQUE INDEX IF NOT EXISTS "customers_restaurant_id_id_key"
  ON "customers"("restaurant_id", "id");
CREATE INDEX IF NOT EXISTS "customers_restaurant_id_status_idx"
  ON "customers"("restaurant_id", "status");

-- Per-customer aggregates on the list (BE-CUS-41).
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_customer_id_status_idx"
  ON "orders"("restaurant_id", "customer_id", "status");

-- 2. customer_consents (current state) -------------------------------------
CREATE TABLE IF NOT EXISTS "customer_consents" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "customer_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "purpose" TEXT NOT NULL DEFAULT 'marketing',
  "state" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "notice_version" TEXT NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "updated_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_consents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "customer_consents_channel_check" CHECK ("channel" IN ('email', 'sms', 'whatsapp')),
  CONSTRAINT "customer_consents_purpose_check" CHECK ("purpose" IN ('marketing')),
  CONSTRAINT "customer_consents_state_check" CHECK ("state" IN ('granted', 'withdrawn', 'unsubscribed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "customer_consents_restaurant_id_customer_id_channel_purpose_key"
  ON "customer_consents"("restaurant_id", "customer_id", "channel", "purpose");
CREATE INDEX IF NOT EXISTS "customer_consents_restaurant_id_channel_purpose_state_idx"
  ON "customer_consents"("restaurant_id", "channel", "purpose", "state");
DO $$ BEGIN
  ALTER TABLE "customer_consents" ADD CONSTRAINT "customer_consents_restaurant_id_customer_id_fkey"
    FOREIGN KEY ("restaurant_id", "customer_id") REFERENCES "customers"("restaurant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. customer_consent_events (append-only proof, DPDP §6(10)) --------------
CREATE TABLE IF NOT EXISTS "customer_consent_events" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "customer_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "from_state" TEXT,
  "to_state" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "notice_version" TEXT NOT NULL,
  "notice_text_hash" TEXT,
  "actor_user_id" TEXT,
  "actor_role" TEXT,
  "campaign_id" TEXT,
  "ip_hash" TEXT,
  "user_agent_family" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_consent_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "customer_consent_events_restaurant_id_customer_id_created_a_idx"
  ON "customer_consent_events"("restaurant_id", "customer_id", "created_at" DESC);
DO $$ BEGIN
  ALTER TABLE "customer_consent_events" ADD CONSTRAINT "customer_consent_events_restaurant_id_customer_id_fkey"
    FOREIGN KEY ("restaurant_id", "customer_id") REFERENCES "customers"("restaurant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Append-only: refuse UPDATE (DELETE is only reachable through the customer
-- cascade, which only a no-activity hard delete can trigger).
CREATE OR REPLACE FUNCTION "customer_consent_events_no_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'customer_consent_events is append-only';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "customer_consent_events_append_only" ON "customer_consent_events";
CREATE TRIGGER "customer_consent_events_append_only"
  BEFORE UPDATE ON "customer_consent_events"
  FOR EACH ROW EXECUTE FUNCTION "customer_consent_events_no_update"();

-- 4. customer_merges (audit; counts and field names only) ------------------
CREATE TABLE IF NOT EXISTS "customer_merges" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "survivor_id" TEXT NOT NULL,
  "merged_id" TEXT NOT NULL,
  "moved" JSONB NOT NULL,
  "field_choices" JSONB NOT NULL,
  "performed_by" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_merges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "customer_merges_restaurant_id_idempotency_key_key"
  ON "customer_merges"("restaurant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "customer_merges_restaurant_id_survivor_id_idx"
  ON "customer_merges"("restaurant_id", "survivor_id");
DO $$ BEGIN
  ALTER TABLE "customer_merges" ADD CONSTRAINT "customer_merges_restaurant_id_fkey"
    FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
