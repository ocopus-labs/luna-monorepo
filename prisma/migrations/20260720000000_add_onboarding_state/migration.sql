-- Server-side onboarding progress for the business setup wizard.
--
-- Why: onboarding progress lived entirely in a `localStorage` blob keyed
-- 'onboarding-wizard'. Three consequences, all of which lost real customer
-- data at the exact moment a new signup is most likely to churn:
--
--   1. Not resumable across devices. Finish step 1 on a laptop, open the app
--      on a phone, and the wizard restarts from zero -- but the Restaurant row
--      already exists, so the user hits a duplicate-name error instead of
--      resuming.
--   2. Clearing browser storage orphans a half-configured business with no
--      server-side way to detect it.
--   3. Nothing could distinguish "finished onboarding" from "abandoned at step
--      2". `status` is 'active' from the moment of creation, so no query --
--      not support tooling, not lifecycle email, not the dashboard -- could
--      find incomplete setups.
--
-- `onboarding_state` is deliberately JSON rather than typed columns: it is
-- wizard-shaped UI state (which step, which optional sections were skipped,
-- summary strings) whose shape changes whenever the wizard changes. Nothing
-- reads it in an aggregate query. The one fact that IS queried -- did this
-- business finish? -- gets its own timestamp column.

ALTER TABLE "restaurants" ADD COLUMN "onboarding_state" JSONB;
ALTER TABLE "restaurants" ADD COLUMN "onboarding_completed_at" TIMESTAMP(3);

-- Backfill every existing business as complete.
--
-- These are live tenants that predate the concept: they were created before
-- there was anything to record, and many are fully configured and taking
-- orders. Leaving them NULL would mean "incomplete", which would show the
-- finish-your-setup banner to the entire existing customer base on deploy.
-- created_at is used rather than now() so the timestamp stays truthful about
-- when the business actually came into existence.
UPDATE "restaurants"
SET "onboarding_completed_at" = "created_at"
WHERE "onboarding_completed_at" IS NULL;

-- Partial index: the only query this column serves is "find businesses that
-- never finished setup". Once backfilled, completed rows are the overwhelming
-- majority and are never scanned for this, so indexing them wastes space.
CREATE INDEX "restaurants_onboarding_incomplete_idx"
  ON "restaurants" ("owner_id")
  WHERE "onboarding_completed_at" IS NULL;
