-- Per-business billing (platform-admin brief §3, §13; PRD 18 amendment D1).
--
-- Hand-authored: the dev database has drift, so `prisma migrate dev` would
-- reset it. DDL follows `prisma migrate diff` against the previous schema,
-- with the user_id/retry_count changes written as renames (not drop + add) and
-- the data steps added.
--
-- Timestamps are `timestamp(3)` holding UTC. `now()` is converted with
-- AT TIME ZONE 'UTC' everywhere: a session in Asia/Kolkata would otherwise
-- store IST wall-clock time.
--
-- NOT applied to staging/prod from this branch. The Dodo metadata PATCH, the
-- MRR backfill (needs Dodo's recurring amount) and the owner notices run
-- afterwards from `scripts/migrate-business-billing.ts` (dry run by default).

BEGIN;

-- ── subscription_plans: versioning (D22) ────────────────────────────────
ALTER TABLE "subscription_plans"
  ADD COLUMN "supersedes_plan_id" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
COMMENT ON COLUMN "subscription_plans"."max_locations" IS 'deprecated (D6): read by nothing, dropped in a later release';

-- ── subscriptions: the payer column is renamed, the business is added ───
ALTER TABLE "subscriptions" RENAME COLUMN "user_id" TO "billing_user_id";
ALTER TABLE "subscriptions" RENAME CONSTRAINT "subscriptions_user_id_fkey" TO "subscriptions_billing_user_id_fkey";
ALTER INDEX "subscriptions_user_id_idx" RENAME TO "subscriptions_billing_user_id_idx";
-- Covered by the UNIQUE index on the same column.
DROP INDEX "subscriptions_dodo_subscription_id_idx";

ALTER TABLE "subscriptions"
  ADD COLUMN "restaurant_id" TEXT,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'free',
  ADD COLUMN "billing_interval" TEXT NOT NULL DEFAULT 'month',
  ADD COLUMN "ended_at" TIMESTAMP(3),
  ADD COLUMN "past_due_ends_at" TIMESTAMP(3),
  ADD COLUMN "pending_plan_id" TEXT,
  ADD COLUMN "pending_plan_effective_at" TIMESTAMP(3),
  ADD COLUMN "comp_until" TIMESTAMP(3),
  ADD COLUMN "last_event_at" TIMESTAMP(3),
  ADD COLUMN "recurring_amount_paise" INTEGER,
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN "tax_id" TEXT,
  ADD COLUMN "billing_legal_name" TEXT,
  ADD COLUMN "billing_state_code" TEXT,
  ADD COLUMN "billing_pincode" TEXT,
  ALTER COLUMN "current_period_start" DROP NOT NULL,
  ALTER COLUMN "current_period_end" DROP NOT NULL;

ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pending_plan_id_fkey" FOREIGN KEY ("pending_plan_id") REFERENCES "subscription_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "subscriptions_restaurant_id_status_idx" ON "subscriptions"("restaurant_id", "status");

-- ── Data step 1: source and status of existing rows ─────────────────────
-- Unknown statuses become history before the CHECK goes on.
UPDATE "subscriptions"
SET "status" = 'canceled'
WHERE "status" NOT IN ('trialing', 'active', 'past_due', 'on_hold', 'canceled', 'expired', 'failed');

UPDATE "subscriptions" s
SET "source" = CASE
  WHEN s."dodo_subscription_id" IS NOT NULL THEN 'dodo'
  WHEN p."slug" = 'free' THEN 'free'
  ELSE 'admin'
END
FROM "subscription_plans" p
WHERE p."id" = s."plan_id";

-- ── Data step 2: each payer's live paid row moves to their primary business
-- A "live paid" row: not free, live status, and either a Dodo subscription or a
-- period that has not ended (admin-set rows). Per payer the newest Dodo row
-- wins, then the newest admin row.
CREATE TEMP TABLE "_bb_primary" AS
SELECT DISTINCT ON (s."billing_user_id")
  s."id" AS "subscription_id",
  s."billing_user_id",
  (
    SELECT r."id"
    FROM "restaurants" r
    WHERE r."owner_id" = s."billing_user_id" AND r."status" = 'active'
    ORDER BY r."created_at" ASC, r."id" ASC
    LIMIT 1
  ) AS "restaurant_id"
FROM "subscriptions" s
WHERE s."source" IN ('dodo', 'admin')
  AND s."status" IN ('trialing', 'active', 'past_due')
  AND (
    s."dodo_subscription_id" IS NOT NULL
    OR s."current_period_end" > (now() AT TIME ZONE 'UTC')
  )
ORDER BY s."billing_user_id", (s."dodo_subscription_id" IS NOT NULL) DESC, s."created_at" DESC;

-- The primary row keeps its plan and Dodo id. An admin-set row becomes an
-- admin comp that ends where its period did. A payer with no active business
-- keeps the row with restaurant_id NULL ("Needs a business", pa06).
UPDATE "subscriptions" s
SET "restaurant_id" = bp."restaurant_id",
    "status" = CASE WHEN s."status" = 'trialing' THEN 'active' ELSE s."status" END,
    "comp_until" = CASE WHEN s."source" = 'admin' THEN s."current_period_end" ELSE NULL END
FROM "_bb_primary" bp
WHERE s."id" = bp."subscription_id";

-- Every other row becomes history: the per-month Free duplicates
-- (BE-PA-15), superseded paid rows without a Dodo id, and anything a later
-- step replaces. A Dodo row that lost (an orphan from BE-PA-09 double
-- billing) keeps its status with no business, so it surfaces in pa06 instead
-- of disappearing while Dodo keeps charging.
UPDATE "subscriptions" s
SET "status" = CASE WHEN s."status" IN ('canceled', 'expired', 'failed') THEN s."status" ELSE 'expired' END,
    "ended_at" = COALESCE(s."ended_at", now() AT TIME ZONE 'UTC'),
    "cancel_at_period_end" = false
WHERE s."id" NOT IN (SELECT "subscription_id" FROM "_bb_primary")
  AND s."dodo_subscription_id" IS NULL;

UPDATE "subscriptions" s
SET "status" = CASE WHEN s."status" = 'trialing' THEN 'active' ELSE s."status" END
WHERE s."id" NOT IN (SELECT "subscription_id" FROM "_bb_primary")
  AND s."dodo_subscription_id" IS NOT NULL
  AND s."status" IN ('trialing', 'active', 'past_due');

-- A row can't be both cancelled and scheduled to cancel (§4 invariant).
UPDATE "subscriptions" SET "cancel_at_period_end" = false WHERE "status" IN ('canceled', 'expired', 'failed');

-- ── Data step 3: the payer's other businesses stay on the plan, free, until
-- the primary's next renewal (D5: source = comp, comp_until).
INSERT INTO "subscriptions" (
  "id", "restaurant_id", "billing_user_id", "plan_id", "status", "source",
  "comp_until", "currency", "metadata", "created_at", "updated_at"
)
SELECT
  gen_random_uuid()::text,
  r."id",
  ps."billing_user_id",
  ps."plan_id",
  'active',
  'comp',
  COALESCE(ps."current_period_end", (now() AT TIME ZONE 'UTC') + interval '30 days'),
  ps."currency",
  jsonb_build_object('migratedFrom', ps."id", 'migration', '20261023100000_business_billing'),
  now() AT TIME ZONE 'UTC',
  now() AT TIME ZONE 'UTC'
FROM "_bb_primary" bp
JOIN "subscriptions" ps ON ps."id" = bp."subscription_id"
JOIN "restaurants" r ON r."owner_id" = bp."billing_user_id"
WHERE bp."restaurant_id" IS NOT NULL
  AND r."id" <> bp."restaurant_id"
  AND r."status" <> 'deleted';

-- ── Data step 4: every other business gets a Free row (no period) ───────
INSERT INTO "subscriptions" (
  "id", "restaurant_id", "billing_user_id", "plan_id", "status", "source",
  "currency", "created_at", "updated_at"
)
SELECT
  gen_random_uuid()::text,
  r."id",
  r."owner_id",
  fp."id",
  'active',
  'free',
  'INR',
  now() AT TIME ZONE 'UTC',
  now() AT TIME ZONE 'UTC'
FROM "restaurants" r
CROSS JOIN (SELECT "id" FROM "subscription_plans" WHERE "slug" = 'free' LIMIT 1) fp
WHERE r."status" <> 'deleted'
  AND NOT EXISTS (
    SELECT 1 FROM "subscriptions" s
    WHERE s."restaurant_id" = r."id"
      AND s."status" IN ('trialing', 'active', 'past_due', 'on_hold')
  );

-- ── Constraints ─────────────────────────────────────────────────────────
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_status_check"
  CHECK ("status" IN ('trialing', 'active', 'past_due', 'on_hold', 'canceled', 'expired', 'failed'));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_source_check"
  CHECK ("source" IN ('free', 'trial', 'dodo', 'comp', 'admin'));
-- §4 invariants that the schema can hold.
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_trial_has_end_check"
  CHECK ("status" <> 'trialing' OR "trial_end" IS NOT NULL);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_no_cancel_on_terminal_check"
  CHECK (NOT ("cancel_at_period_end" AND "status" IN ('canceled', 'expired', 'failed')));
-- One live row per business.
CREATE UNIQUE INDEX "subscriptions_one_live_per_business" ON "subscriptions" ("restaurant_id")
  WHERE "status" IN ('trialing', 'active', 'past_due', 'on_hold');

-- ── usage_records: one row per business and IST calendar month ──────────
ALTER TABLE "usage_records" DROP CONSTRAINT "usage_records_subscription_id_fkey";
DROP INDEX "usage_records_subscription_id_restaurant_id_period_start_key";
DROP INDEX "usage_records_subscription_id_idx";
DROP INDEX "usage_records_restaurant_id_idx";
ALTER TABLE "usage_records" ALTER COLUMN "subscription_id" DROP NOT NULL;

-- Fold: rows were keyed by (subscription, business, server-local month
-- start). Normalise each to its Asia/Kolkata month [start, next start) and
-- sum the counts, so a business never has two rows for one month.
CREATE TEMP TABLE "_bb_usage" AS
SELECT
  "restaurant_id",
  date_trunc('month', "period_start" + interval '5 hours 30 minutes') - interval '5 hours 30 minutes' AS "period_start",
  SUM("orders_count")::int AS "orders_count",
  MIN("created_at") AS "created_at"
FROM "usage_records"
GROUP BY 1, 2;

DELETE FROM "usage_records";

INSERT INTO "usage_records" ("id", "restaurant_id", "period_start", "period_end", "orders_count", "created_at", "updated_at")
SELECT
  gen_random_uuid()::text,
  u."restaurant_id",
  u."period_start",
  u."period_start" + interval '5 hours 30 minutes' + interval '1 month' - interval '5 hours 30 minutes',
  u."orders_count",
  u."created_at",
  now() AT TIME ZONE 'UTC'
FROM "_bb_usage" u;

CREATE UNIQUE INDEX "usage_records_restaurant_id_period_start_key" ON "usage_records"("restaurant_id", "period_start");

-- ── webhook_events: claim/attempt model (§5) ────────────────────────────
ALTER TABLE "webhook_events" RENAME COLUMN "retry_count" TO "attempts";
ALTER TABLE "webhook_events"
  ADD COLUMN "event_timestamp" TIMESTAMP(3),
  ADD COLUMN "dodo_subscription_id" TEXT,
  ADD COLUMN "restaurant_id" TEXT,
  ADD COLUMN "next_attempt_at" TIMESTAMP(3),
  ALTER COLUMN "status" SET DEFAULT 'processing';
-- `pending_retry` was never read and `pending` was an unfinished claim: both
-- are retried as failed.
UPDATE "webhook_events" SET "status" = 'failed' WHERE "status" IN ('pending', 'pending_retry');
UPDATE "webhook_events"
SET "event_timestamp" = ("payload"->>'timestamp')::timestamptz AT TIME ZONE 'UTC',
    "dodo_subscription_id" = "payload"->'data'->>'subscription_id'
WHERE "payload" ? 'timestamp';
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_status_check"
  CHECK ("status" IN ('processing', 'processed', 'ignored', 'stale', 'failed', 'needs_attention'));
DROP INDEX "webhook_events_status_idx";
CREATE INDEX "webhook_events_status_next_attempt_at_idx" ON "webhook_events"("status", "next_attempt_at");
CREATE INDEX "webhook_events_dodo_subscription_id_idx" ON "webhook_events"("dodo_subscription_id");
CREATE INDEX "webhook_events_restaurant_id_idx" ON "webhook_events"("restaurant_id");

-- ── impersonation_sessions: reason and mode (used from phase B, §9) ─────
ALTER TABLE "impersonation_sessions"
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'read',
  ADD COLUMN "ended_at" TIMESTAMP(3),
  ADD COLUMN "end_reason" TEXT;

-- ── New tables ──────────────────────────────────────────────────────────
CREATE TABLE "trial_grants" (
    "owner_user_id" TEXT NOT NULL,
    "restaurant_id" TEXT,
    "plan_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "gstin_key" TEXT,
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trial_grants_pkey" PRIMARY KEY ("owner_user_id")
);
CREATE UNIQUE INDEX "trial_grants_gstin_key_key" ON "trial_grants"("gstin_key");
CREATE INDEX "trial_grants_restaurant_id_idx" ON "trial_grants"("restaurant_id");
ALTER TABLE "trial_grants" ADD CONSTRAINT "trial_grants_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "trial_grants" ADD CONSTRAINT "trial_grants_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "subscription_payments" (
    "id" TEXT NOT NULL,
    "dodo_payment_id" TEXT NOT NULL,
    "restaurant_id" TEXT,
    "subscription_id" TEXT,
    "status" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "tax_paise" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "invoice_id" TEXT,
    "invoice_url" TEXT,
    "paid_at" TIMESTAMP(3),
    "refunded_paise" INTEGER NOT NULL DEFAULT 0,
    "refunded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_payments_status_check" CHECK ("status" IN ('succeeded', 'failed')),
    CONSTRAINT "subscription_payments_amounts_check" CHECK ("amount_paise" >= 0 AND "tax_paise" >= 0 AND "refunded_paise" >= 0)
);
CREATE UNIQUE INDEX "subscription_payments_dodo_payment_id_key" ON "subscription_payments"("dodo_payment_id");
CREATE INDEX "subscription_payments_restaurant_id_paid_at_idx" ON "subscription_payments"("restaurant_id", "paid_at" DESC);
CREATE INDEX "subscription_payments_paid_at_idx" ON "subscription_payments"("paid_at");
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "subscription_mrr_events" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT,
    "subscription_id" TEXT,
    "kind" TEXT NOT NULL,
    "mrr_before_paise" INTEGER NOT NULL,
    "mrr_after_paise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "cause" TEXT,
    "backfill" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_mrr_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_mrr_events_kind_check" CHECK ("kind" IN ('new', 'expansion', 'contraction', 'churn', 'reactivation'))
);
CREATE INDEX "subscription_mrr_events_restaurant_id_occurred_at_idx" ON "subscription_mrr_events"("restaurant_id", "occurred_at");
CREATE INDEX "subscription_mrr_events_subscription_id_occurred_at_idx" ON "subscription_mrr_events"("subscription_id", "occurred_at");
CREATE INDEX "subscription_mrr_events_occurred_at_idx" ON "subscription_mrr_events"("occurred_at");
ALTER TABLE "subscription_mrr_events" ADD CONSTRAINT "subscription_mrr_events_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_mrr_events" ADD CONSTRAINT "subscription_mrr_events_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "platform_audit_logs" (
    "id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "restaurant_id" TEXT,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "impersonation_session_id" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "platform_audit_logs_created_at_idx" ON "platform_audit_logs"("created_at" DESC);
CREATE INDEX "platform_audit_logs_actor_user_id_created_at_idx" ON "platform_audit_logs"("actor_user_id", "created_at" DESC);
CREATE INDEX "platform_audit_logs_target_type_target_id_idx" ON "platform_audit_logs"("target_type", "target_id");
CREATE INDEX "platform_audit_logs_restaurant_id_created_at_idx" ON "platform_audit_logs"("restaurant_id", "created_at" DESC);
-- Append-only: refuse UPDATE and DELETE at the database, not just the API.
CREATE OR REPLACE FUNCTION "platform_audit_logs_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'platform_audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "platform_audit_logs_no_update_delete"
  BEFORE UPDATE OR DELETE ON "platform_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "platform_audit_logs_append_only"();

CREATE TABLE "notice_deliveries" (
    "id" TEXT NOT NULL,
    "notice_key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "restaurant_id" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notice_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notice_deliveries_status_check" CHECK ("status" IN ('sent', 'suppressed', 'failed'))
);
CREATE UNIQUE INDEX "notice_deliveries_notice_key_user_id_key" ON "notice_deliveries"("notice_key", "user_id");
CREATE INDEX "notice_deliveries_created_at_idx" ON "notice_deliveries"("created_at");

DROP TABLE "_bb_primary";
DROP TABLE "_bb_usage";

COMMIT;
