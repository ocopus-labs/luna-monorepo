-- Perf PR 1 (perf-plan §1.4.3): the outbox poller's claim filters on
-- processed = false AND dead_lettered_at IS NULL, ordered by created_at. The
-- old [processed, created_at] index also walks every dead-lettered row at the
-- head of the queue on each poll. A partial index holds only live rows, so the
-- poll stays constant-time however many rows have been processed or dead-
-- lettered. Prisma 7 can't describe a partial index, so it is listed in
-- prisma/schema-drift-allowlist.sql.
--
-- A plain CREATE INDEX briefly blocks inserts into outbox_events (every order
-- write adds one). The poller prunes the table to 7 days from this release
-- on; on a large existing table, create the index CONCURRENTLY by hand first
-- (outside a transaction) and this IF NOT EXISTS becomes a no-op.
CREATE INDEX IF NOT EXISTS "outbox_events_pending_idx"
  ON "outbox_events" ("created_at")
  WHERE "processed" = false AND "dead_lettered_at" IS NULL;
