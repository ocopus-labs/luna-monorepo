-- Agent: persisted assistant conversations.
--
-- B1 of docs/AGENT-BUILD-BATCHES.md. Five new tables, no changes to existing
-- ones, so this is safe to apply while the app is running.
--
-- Hand-authored per CLAUDE.md: the dev DB has drifted and `prisma migrate dev`
-- would reset it. The DDL below was cross-checked against
-- `prisma migrate diff --from-schema-datasource --to-schema-datamodel`; that
-- diff also proposed renaming `menu_item_reviews_restaurant_id_menu_item_id_end_customer_id_ke`,
-- which is pre-existing drift from an earlier migration and deliberately not
-- carried here.

-- CreateTable
CREATE TABLE "agent_sessions" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "message_count" INTEGER NOT NULL DEFAULT 0,
    "last_message_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider_slug" TEXT,
    "model_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_messages" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "parts" JSONB NOT NULL,
    "seq" INTEGER NOT NULL,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "latency_ms" INTEGER,
    "model_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tool_calls" (
    "id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "tool_call_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "input" JSONB,
    "output" JSONB,
    "error_text" TEXT,
    "required_approval" BOOLEAN NOT NULL DEFAULT false,
    "approved" BOOLEAN,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_tool_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_feedback" (
    "id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "rating" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_usage_daily" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_minor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_usage_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_sessions_restaurant_id_user_id_archived_deleted_at_pi_idx" ON "agent_sessions"("restaurant_id", "user_id", "archived", "deleted_at", "pinned", "last_message_at");

-- CreateIndex
CREATE INDEX "agent_sessions_restaurant_id_user_id_last_message_at_idx" ON "agent_sessions"("restaurant_id", "user_id", "last_message_at");

-- CreateIndex
CREATE INDEX "agent_messages_session_id_created_at_idx" ON "agent_messages"("session_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_messages_session_id_seq_key" ON "agent_messages"("session_id", "seq");

-- CreateIndex
CREATE INDEX "agent_tool_calls_message_id_idx" ON "agent_tool_calls"("message_id");

-- CreateIndex
CREATE INDEX "agent_tool_calls_restaurant_id_created_at_idx" ON "agent_tool_calls"("restaurant_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_tool_calls_restaurant_id_required_approval_created_at_idx" ON "agent_tool_calls"("restaurant_id", "required_approval", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tool_calls_message_id_tool_call_id_key" ON "agent_tool_calls"("message_id", "tool_call_id");

-- CreateIndex
CREATE INDEX "agent_feedback_message_id_idx" ON "agent_feedback"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_feedback_message_id_user_id_key" ON "agent_feedback"("message_id", "user_id");

-- CreateIndex
CREATE INDEX "agent_usage_daily_restaurant_id_date_idx" ON "agent_usage_daily"("restaurant_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "agent_usage_daily_restaurant_id_user_id_date_key" ON "agent_usage_daily"("restaurant_id", "user_id", "date");

-- AddForeignKey
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "agent_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "agent_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_usage_daily" ADD CONSTRAINT "agent_usage_daily_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_usage_daily" ADD CONSTRAINT "agent_usage_daily_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
