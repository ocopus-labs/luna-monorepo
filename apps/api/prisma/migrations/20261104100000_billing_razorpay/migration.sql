-- Razorpay billing phase B (billing-razorpay brief §3, §6, §11; BE-RZP-03,
-- -04, -07): new subscribers bill through ocopus's own Razorpay account.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- ── subscriptions: source = razorpay and the Razorpay ids (BE-RZP-03) ─────

ALTER TABLE "subscriptions" DROP CONSTRAINT IF EXISTS "subscriptions_source_check";
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_source_check"
    CHECK ("source" IN ('free', 'trial', 'dodo', 'razorpay', 'comp', 'admin'));

ALTER TABLE "subscriptions"
  ADD COLUMN "razorpay_subscription_id" TEXT,
  ADD COLUMN "razorpay_customer_id" TEXT,
  ADD COLUMN "pending_rzp_subscription_id" TEXT,
  ADD COLUMN "superseded_by" TEXT,
  ADD COLUMN "cancel_requested_at" TIMESTAMP(3),
  ADD COLUMN "mandate_method" TEXT,
  ADD COLUMN "mandate_masked" TEXT;

CREATE UNIQUE INDEX "subscriptions_razorpay_subscription_id_key"
  ON "subscriptions"("razorpay_subscription_id");
CREATE UNIQUE INDEX "subscriptions_pending_rzp_subscription_id_key"
  ON "subscriptions"("pending_rzp_subscription_id");

-- A Razorpay-billed row always carries its subscription id; nothing else does.
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_razorpay_id_check"
    CHECK (("source" = 'razorpay') = ("razorpay_subscription_id" IS NOT NULL));

-- ── subscription_plans: one Razorpay plan per interval (BE-RZP-04) ────────

ALTER TABLE "subscription_plans"
  ADD COLUMN "rzp_plan_id_monthly" TEXT,
  ADD COLUMN "rzp_plan_id_yearly" TEXT,
  ADD COLUMN "rzp_plan_origin_monthly" TEXT,
  ADD COLUMN "rzp_plan_origin_yearly" TEXT;

CREATE UNIQUE INDEX "subscription_plans_rzp_plan_id_monthly_key"
  ON "subscription_plans"("rzp_plan_id_monthly");
CREATE UNIQUE INDEX "subscription_plans_rzp_plan_id_yearly_key"
  ON "subscription_plans"("rzp_plan_id_yearly");

ALTER TABLE "subscription_plans"
  ADD CONSTRAINT "subscription_plans_rzp_origin_check"
    CHECK (("rzp_plan_origin_monthly" IS NULL OR "rzp_plan_origin_monthly" IN ('created', 'adopted'))
       AND ("rzp_plan_origin_yearly" IS NULL OR "rzp_plan_origin_yearly" IN ('created', 'adopted'))
       AND (("rzp_plan_id_monthly" IS NULL) = ("rzp_plan_origin_monthly" IS NULL))
       AND (("rzp_plan_id_yearly" IS NULL) = ("rzp_plan_origin_yearly" IS NULL)));

-- ── webhook_events: unique per provider (BE-RZP-07) ───────────────────────
-- Existing ids are already distinct (one global UNIQUE), so the composite
-- index builds without conflicts.

CREATE UNIQUE INDEX "webhook_events_provider_event_id_key"
  ON "webhook_events"("provider", "event_id");
DROP INDEX IF EXISTS "webhook_events_event_id_key";

-- Razorpay billing stores an event first and processes it after the 200
-- (BE-RZP-08): `pending` = stored, not yet run.
ALTER TABLE "webhook_events" DROP CONSTRAINT IF EXISTS "webhook_events_status_check";
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_status_check"
  CHECK ("status" IN ('pending', 'processing', 'processed', 'ignored', 'stale', 'failed', 'needs_attention'));

ALTER TABLE "webhook_events" ADD COLUMN "gateway_subscription_id" TEXT;
UPDATE "webhook_events"
   SET "gateway_subscription_id" = "dodo_subscription_id"
 WHERE "dodo_subscription_id" IS NOT NULL;
CREATE INDEX "webhook_events_gateway_subscription_id_idx"
  ON "webhook_events"("gateway_subscription_id");

COMMIT;
