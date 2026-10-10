-- Customers phase C: campaigns dispatch (customers-brief §6.7, §6.9; BE-CUS-07,
-- -08, -40, -42). Hand-authored (the dev DB has drift; never `migrate dev` /
-- `reset`). Not applied to staging/prod by the PR that adds it.

-- ── customer_segments ─────────────────────────────────────────────────────
ALTER TABLE "customer_segments"
  ADD COLUMN "email_reachable_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "refreshed_at" TIMESTAMP(3);

-- ── campaigns ─────────────────────────────────────────────────────────────
ALTER TABLE "campaigns"
  ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'all',
  ADD COLUMN "idempotency_key" TEXT,
  ADD COLUMN "send_request_hash" TEXT,
  ADD COLUMN "send_started_at" TIMESTAMP(3),
  ADD COLUMN "send_finished_at" TIMESTAMP(3),
  ADD COLUMN "paused_reason" TEXT,
  ADD COLUMN "resume_at" TIMESTAMP(3),
  ADD COLUMN "audience_snapshot" JSONB,
  ADD COLUMN "from_name" TEXT,
  ADD COLUMN "reply_to" TEXT,
  ADD COLUMN "footer_version" TEXT;

UPDATE "campaigns" SET "audience" = 'segment' WHERE "segment_id" IS NOT NULL;

-- The legacy `both` channel was never dispatched (the processor was a stub,
-- BE-CUS-08); it becomes email, the only channel at launch.
UPDATE "campaigns" SET "channel" = 'email'
WHERE "channel" NOT IN ('email', 'sms', 'whatsapp');
ALTER TABLE "campaigns" ALTER COLUMN "channel" SET DEFAULT 'email';

-- A legacy `sending` row was "sent" by the stub without contacting anyone;
-- nothing can resume it, so it is marked failed rather than left hanging.
UPDATE "campaigns" SET "status" = 'failed', "paused_reason" = NULL
WHERE "status" NOT IN ('draft', 'scheduled', 'sending', 'sent', 'partially_failed', 'failed', 'paused', 'cancelled')
   OR "status" = 'sending';
-- Legacy `scheduled` rows had no job behind them (BE-CUS-42): back to draft so
-- nothing fires unannounced when this ships.
UPDATE "campaigns" SET "status" = 'draft', "scheduled_at" = NULL WHERE "status" = 'scheduled';

ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_channel_check" CHECK ("channel" IN ('email', 'sms', 'whatsapp')),
  ADD CONSTRAINT "campaigns_status_check" CHECK (
    "status" IN ('draft', 'scheduled', 'sending', 'sent', 'partially_failed', 'failed', 'paused', 'cancelled')
  ),
  ADD CONSTRAINT "campaigns_audience_check" CHECK ("audience" IN ('all', 'segment'));

CREATE UNIQUE INDEX "campaigns_restaurant_id_idempotency_key_key"
  ON "campaigns" ("restaurant_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX "campaigns_status_scheduled_at_idx" ON "campaigns" ("status", "scheduled_at");

-- ── campaign_recipients ───────────────────────────────────────────────────
ALTER TABLE "campaign_recipients"
  ADD COLUMN "restaurant_id" TEXT,
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'email',
  ADD COLUMN "claimed_at" TIMESTAMP(3),
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "provider_message_id" TEXT,
  ADD COLUMN "error_code" TEXT,
  ADD COLUMN "excluded_reason" TEXT,
  ADD COLUMN "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "campaign_recipients" r
SET "restaurant_id" = c."restaurant_id"
FROM "campaigns" c
WHERE c."id" = r."campaign_id" AND r."restaurant_id" IS NULL;

ALTER TABLE "campaign_recipients" ALTER COLUMN "restaurant_id" SET NOT NULL;

-- Legacy statuses: the stub wrote `sent`/`failed` without sending anything.
UPDATE "campaign_recipients" SET "status" = 'failed', "error_code" = 'LEGACY_STUB'
WHERE "status" NOT IN ('pending', 'sending', 'sent', 'failed', 'deferred', 'excluded', 'cancelled');

-- Dedupe before the unique (§6.9 C): keep the first row per (campaign, customer).
DO $$
DECLARE removed INTEGER;
BEGIN
  DELETE FROM "campaign_recipients"
  WHERE ctid NOT IN (
    SELECT min(ctid) FROM "campaign_recipients"
    GROUP BY "campaign_id", "customer_id", "channel"
  );
  GET DIAGNOSTICS removed = ROW_COUNT;
  RAISE NOTICE 'campaign_recipients duplicates removed: %', removed;
END $$;

ALTER TABLE "campaign_recipients"
  ADD CONSTRAINT "campaign_recipients_status_check" CHECK (
    "status" IN ('pending', 'sending', 'sent', 'failed', 'deferred', 'excluded', 'cancelled')
  ),
  ADD CONSTRAINT "campaign_recipients_channel_check" CHECK ("channel" IN ('email', 'sms', 'whatsapp'));

CREATE UNIQUE INDEX "campaign_recipients_campaign_id_customer_id_channel_key"
  ON "campaign_recipients" ("campaign_id", "customer_id", "channel");
CREATE INDEX "campaign_recipients_restaurant_id_customer_id_sent_at_idx"
  ON "campaign_recipients" ("restaurant_id", "customer_id", "sent_at");

-- Deleting a customer no longer 500s on its recipient rows (CAT-39, BE-CUS-35).
ALTER TABLE "campaign_recipients" DROP CONSTRAINT "campaign_recipients_customer_id_fkey";
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── marketing_send_counters (daily cap, D14) ──────────────────────────────
CREATE TABLE "marketing_send_counters" (
  "restaurant_id" TEXT NOT NULL,
  "day" DATE NOT NULL,
  "channel" TEXT NOT NULL,
  "sent" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "marketing_send_counters_pkey" PRIMARY KEY ("restaurant_id", "day", "channel"),
  CONSTRAINT "marketing_send_counters_sent_check" CHECK ("sent" >= 0)
);
ALTER TABLE "marketing_send_counters" ADD CONSTRAINT "marketing_send_counters_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
