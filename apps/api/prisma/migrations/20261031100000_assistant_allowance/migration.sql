-- Assistant phase B (ai-assistant-api-keys brief BE-AI-05, BE-AI-10,
-- BE-AI-16; decisions D5-D9, D11, D19).
--
--  1. Plan limits for the assistant allowance: messages per business-local
--     month and for the app-side trial. Planning defaults, editable from the
--     platform plan editor (not final pricing).
--  2. The allowance counter (one row per business per period) and the ledger
--     (plan/pack/comp grants, consumption per turn, releases).
--  3. Tool-call audit rows survive the retention purge of their conversation:
--     the foreign keys become nullable and SET NULL.
--  4. New AI models arrive disabled.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- 1. Plan limits ------------------------------------------------------------
ALTER TABLE "subscription_plans"
  ADD COLUMN "ai_messages_per_period" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ai_trial_messages" INTEGER NOT NULL DEFAULT 0;

UPDATE "subscription_plans" SET "ai_messages_per_period" = 1000, "ai_trial_messages" = 150
  WHERE "slug" = 'pro';
UPDATE "subscription_plans" SET "ai_messages_per_period" = 5000, "ai_trial_messages" = 150
  WHERE "slug" = 'enterprise';

-- 2. Allowance --------------------------------------------------------------
CREATE TABLE "ai_allowance_periods" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "plan_limit" INTEGER NOT NULL,
    "bonus" INTEGER NOT NULL DEFAULT 0,
    "used" INTEGER NOT NULL DEFAULT 0,
    "warned_80_at" TIMESTAMP(3),
    "warned_100_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ai_allowance_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_allowance_periods_used_check" CHECK ("used" >= 0),
    CONSTRAINT "ai_allowance_periods_bonus_check" CHECK ("bonus" >= 0)
);

CREATE UNIQUE INDEX "ai_allowance_periods_restaurant_id_period_key_key"
  ON "ai_allowance_periods"("restaurant_id", "period_key");

ALTER TABLE "ai_allowance_periods"
  ADD CONSTRAINT "ai_allowance_periods_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ai_allowance_ledger" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "messages" INTEGER NOT NULL,
    "user_id" TEXT,
    "session_id" TEXT,
    "created_by_id" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_allowance_ledger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_allowance_ledger_kind_check"
      CHECK ("kind" IN ('grant', 'consume', 'release')),
    CONSTRAINT "ai_allowance_ledger_source_check"
      CHECK ("source" IN ('plan', 'pack', 'comp', 'turn'))
);

CREATE INDEX "ai_allowance_ledger_restaurant_id_period_key_created_at_idx"
  ON "ai_allowance_ledger"("restaurant_id", "period_key", "created_at");

ALTER TABLE "ai_allowance_ledger"
  ADD CONSTRAINT "ai_allowance_ledger_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Tool-call audit rows outlive their conversation -------------------------
ALTER TABLE "agent_tool_calls" ALTER COLUMN "message_id" DROP NOT NULL;
ALTER TABLE "agent_tool_calls" ALTER COLUMN "session_id" DROP NOT NULL;
ALTER TABLE "agent_tool_calls" DROP CONSTRAINT "agent_tool_calls_message_id_fkey";
ALTER TABLE "agent_tool_calls" DROP CONSTRAINT "agent_tool_calls_session_id_fkey";
ALTER TABLE "agent_tool_calls"
  ADD CONSTRAINT "agent_tool_calls_message_id_fkey"
  FOREIGN KEY ("message_id") REFERENCES "agent_messages"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "agent_tool_calls"
  ADD CONSTRAINT "agent_tool_calls_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- 4. New models arrive disabled ---------------------------------------------
ALTER TABLE "ai_models" ALTER COLUMN "enabled" SET DEFAULT false;

COMMIT;
