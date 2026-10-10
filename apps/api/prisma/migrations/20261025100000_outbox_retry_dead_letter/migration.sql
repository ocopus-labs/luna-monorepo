-- Outbox retry + dead-letter (load-benchmark bug #2).
--
-- Before this, a row whose enqueue failed stayed `processed = false` and was
-- re-selected as one of the oldest 50 on every 5 s tick forever, blocking
-- every row behind it. Now each failure is counted, retried with backoff and,
-- after OUTBOX_MAX_ATTEMPTS, dead-lettered out of the poll.
--
-- Additive only: existing rows get attempts = 0, next_attempt_at = now(),
-- not dead-lettered, so the stuck `order.created` backlog is picked up by
-- the fixed poller as-is.

-- AlterTable
ALTER TABLE "outbox_events"
    ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "last_error" TEXT,
    ADD COLUMN "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "dead_lettered_at" TIMESTAMP(3);

-- The column default is evaluated in the session time zone, but Prisma writes
-- these timestamp(3) columns in UTC. Pending rows are due as of when they were
-- written (created_at, UTC), so a non-UTC session can't push the backlog into
-- the future. Processed rows never read the column.
UPDATE "outbox_events" SET "next_attempt_at" = "created_at" WHERE "processed" = false;

-- The poll: WHERE processed = false AND dead_lettered_at IS NULL
-- AND next_attempt_at <= now() ORDER BY created_at LIMIT 50. Partial, so it
-- only ever holds the pending rows, however large the processed history grows.
-- Prisma cannot express partial indexes; documented on the model instead.
CREATE INDEX "outbox_events_pending_idx"
    ON "outbox_events"("created_at")
    WHERE ("processed" = false AND "dead_lettered_at" IS NULL);
