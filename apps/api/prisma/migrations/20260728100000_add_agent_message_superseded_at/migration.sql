-- Agent: regeneration supersedes a turn instead of deleting it.
--
-- B4 of docs/AGENT-BUILD-BATCHES.md. One nullable column and one index on a
-- table only the assistant writes to, so this is safe to apply while the app is
-- running: existing rows default to NULL, which is "live", and every query
-- added in B4 filters on `superseded_at IS NULL`.
--
-- The column exists rather than a DELETE because `agent_tool_calls` cascades
-- from `agent_messages`. Hard-deleting a regenerated turn would take the audit
-- trail of what the assistant actually changed in the business with it — an
-- operator clicking "retry" must not be able to erase that.
--
-- Hand-authored per CLAUDE.md: the dev DB has drifted and `prisma migrate dev`
-- would reset it.

-- AlterTable
ALTER TABLE "agent_messages" ADD COLUMN "superseded_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "agent_messages_session_id_superseded_at_seq_idx" ON "agent_messages"("session_id", "superseded_at", "seq");
