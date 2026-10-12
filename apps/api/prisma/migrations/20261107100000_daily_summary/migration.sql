-- The owner's daily summary on WhatsApp / email (restroiq-gaps-brief §1.7,
-- WA-03).
--
-- `notification_recipients`: a member who receives the summary, on WhatsApp
-- (a verified number) or email (their account email). The address is
-- encrypted (`address_enc`); `address_hash` is a keyed HMAC for STOP lookups
-- and dedupe. The member's role is re-checked at every send.
--
-- `daily_summary_deliveries`: one row per recipient per business day (the
-- idempotency key `dedupe_key`) with its delivery status; "send me a test"
-- rows are `kind = 'test'` with their own key.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

CREATE TABLE "notification_recipients" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "address_enc" TEXT NOT NULL,
  "address_hash" TEXT NOT NULL,
  "address_last4" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "verified_at" TIMESTAMP(3),
  "opt_in_at" TIMESTAMP(3),
  "notice_version" TEXT,
  "stopped_at" TIMESTAMP(3),
  "stopped_via" TEXT,
  "code_hash" TEXT,
  "code_expires_at" TIMESTAMP(3),
  "code_attempts" INTEGER NOT NULL DEFAULT 0,
  "code_sends" INTEGER NOT NULL DEFAULT 0,
  "code_window_started_at" TIMESTAMP(3),
  "created_by_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "notification_recipients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_recipients_restaurant_id_channel_address_hash_key"
  ON "notification_recipients"("restaurant_id", "channel", "address_hash");

CREATE INDEX "notification_recipients_address_hash_idx"
  ON "notification_recipients"("address_hash");

CREATE INDEX "notification_recipients_restaurant_id_status_idx"
  ON "notification_recipients"("restaurant_id", "status");

CREATE INDEX "notification_recipients_user_id_idx"
  ON "notification_recipients"("user_id");

ALTER TABLE "notification_recipients"
  ADD CONSTRAINT "notification_recipients_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Erasing a user removes their recipients (R7).
ALTER TABLE "notification_recipients"
  ADD CONSTRAINT "notification_recipients_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "daily_summary_deliveries" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "recipient_id" TEXT NOT NULL,
  "business_day" DATE NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'scheduled',
  "dedupe_key" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "provider_message_id" TEXT,
  "error" TEXT,
  "sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "daily_summary_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "daily_summary_deliveries_dedupe_key_key"
  ON "daily_summary_deliveries"("dedupe_key");

CREATE INDEX "daily_summary_deliveries_recipient_id_business_day_idx"
  ON "daily_summary_deliveries"("recipient_id", "business_day");

CREATE INDEX "daily_summary_deliveries_restaurant_id_business_day_idx"
  ON "daily_summary_deliveries"("restaurant_id", "business_day");

CREATE INDEX "daily_summary_deliveries_provider_message_id_idx"
  ON "daily_summary_deliveries"("provider_message_id");

ALTER TABLE "daily_summary_deliveries"
  ADD CONSTRAINT "daily_summary_deliveries_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "daily_summary_deliveries"
  ADD CONSTRAINT "daily_summary_deliveries_recipient_id_fkey"
  FOREIGN KEY ("recipient_id") REFERENCES "notification_recipients"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
