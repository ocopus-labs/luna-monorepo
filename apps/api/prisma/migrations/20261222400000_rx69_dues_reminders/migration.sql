-- RX-69 (retail-erp-plan §6 M2b, §9 K1): dues reminders with a statement link.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the new models,
-- plus CHECKs, one partial unique index and SQL-only foreign keys Prisma
-- doesn't model here (all in schema-drift-allowlist.sql).
--
-- 1. Three NEW tables, keyed by business_id:
--      receivable_reminder_settings  the business's schedule (one row, off by
--                                    default; business terms only)
--      customer_statement_links      a customer's public statement link: the
--                                    token's SHA-256 only, expiry, revocation
--      receivable_reminders          each reminder sent: trigger, who, status,
--                                    channels, balance/overdue at the time
--    No personal data in any of them (ids, amounts, flags).
--    FKs: business_id → businesses (CASCADE, as every tenant table) and
--    (business_id, customer_id) → customers (RESTRICT: a customer is erased
--    by anonymising, never deleted); a reminder's link → its link (SET NULL).
--    Each takes a SHARE ROW EXCLUSIVE lock on the parent only while the
--    empty new table is validated (milliseconds).
-- 2. CHECKs: statuses, triggers and channels from @ocopus/domain
--    dues-reminders.ts; the schedule's day limits and HH:mm times.
-- 3. One scheduled reminder per customer per ISO week (partial unique
--    index): two API instances or two ticks can't both send it.
--
-- Nothing on an existing table changes. Additive; rollback =
-- DROP TABLE "receivable_reminders", "customer_statement_links",
-- "receivable_reminder_settings".
-- Not applied to staging/prod by this PR.
-- CreateTable
CREATE TABLE "receivable_reminder_settings" (
    "business_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "overdue_days" INTEGER NOT NULL DEFAULT 7,
    "quiet_start" TEXT NOT NULL DEFAULT '21:00',
    "quiet_end" TEXT NOT NULL DEFAULT '09:00',
    "channels" TEXT[] DEFAULT ARRAY['email']::TEXT[],
    "link_days" INTEGER NOT NULL DEFAULT 14,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receivable_reminder_settings_pkey" PRIMARY KEY ("business_id")
);

-- CreateTable
CREATE TABLE "customer_statement_links" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_reason" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_opened_at" TIMESTAMPTZ(3),
    "open_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "customer_statement_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receivable_reminders" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "link_id" TEXT,
    "trigger" TEXT NOT NULL,
    "sent_by" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "channels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "balance" DECIMAL(14,2) NOT NULL,
    "overdue" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "week_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "receivable_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_statement_links_token_hash_key" ON "customer_statement_links"("token_hash");

-- CreateIndex
CREATE INDEX "customer_statement_links_business_id_customer_id_created_at_idx" ON "customer_statement_links"("business_id", "customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "receivable_reminders_business_id_customer_id_created_at_idx" ON "receivable_reminders"("business_id", "customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "receivable_reminders_business_id_created_at_idx" ON "receivable_reminders"("business_id", "created_at" DESC);


-- CHECKs (domain: dues-reminders.ts).
ALTER TABLE "receivable_reminder_settings"
  ADD CONSTRAINT "receivable_reminder_settings_overdue_days_check" CHECK ("overdue_days" BETWEEN 1 AND 365),
  ADD CONSTRAINT "receivable_reminder_settings_link_days_check" CHECK ("link_days" BETWEEN 1 AND 60),
  ADD CONSTRAINT "receivable_reminder_settings_quiet_check" CHECK (
    "quiet_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "quiet_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT "receivable_reminder_settings_channels_check" CHECK (
    "channels" <@ ARRAY['email', 'sms', 'whatsapp']::TEXT[]);

ALTER TABLE "customer_statement_links"
  ADD CONSTRAINT "customer_statement_links_revoked_check" CHECK (
    ("revoked_at" IS NULL AND "revoked_reason" IS NULL)
    OR ("revoked_at" IS NOT NULL AND "revoked_reason" IN ('replaced', 'cleared', 'erased', 'merged')));

ALTER TABLE "receivable_reminders"
  ADD CONSTRAINT "receivable_reminders_trigger_check" CHECK ("trigger" IN ('manual', 'scheduled')),
  ADD CONSTRAINT "receivable_reminders_status_check" CHECK (
    "status" IN ('pending', 'sent', 'suppressed', 'failed', 'no_contact', 'opted_out')),
  ADD CONSTRAINT "receivable_reminders_channels_check" CHECK (
    "channels" <@ ARRAY['email', 'sms', 'whatsapp']::TEXT[]),
  -- A scheduled reminder has its week and no sender; one by hand the reverse.
  ADD CONSTRAINT "receivable_reminders_trigger_shape_check" CHECK (
    ("trigger" = 'scheduled' AND "week_key" IS NOT NULL AND "sent_by" IS NULL)
    OR ("trigger" = 'manual' AND "week_key" IS NULL AND "sent_by" IS NOT NULL));

-- One scheduled reminder per customer per week (Prisma has no partial unique).
CREATE UNIQUE INDEX "receivable_reminders_one_scheduled_per_week"
  ON "receivable_reminders" ("business_id", "customer_id", "week_key")
  WHERE "trigger" = 'scheduled';

-- SQL-only FKs (the models have no relation fields).
ALTER TABLE "receivable_reminder_settings"
  ADD CONSTRAINT "receivable_reminder_settings_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "customer_statement_links"
  ADD CONSTRAINT "customer_statement_links_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "customer_statement_links_customer_fkey"
  FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "receivable_reminders"
  ADD CONSTRAINT "receivable_reminders_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "receivable_reminders_customer_fkey"
  FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "receivable_reminders_link_id_fkey"
  FOREIGN KEY ("link_id") REFERENCES "customer_statement_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;
