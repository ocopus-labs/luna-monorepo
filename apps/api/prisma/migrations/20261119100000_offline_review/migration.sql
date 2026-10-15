-- OFF-04 (offline-write-brief §4.8, §12.4, BE-OFF-09): the manager review
-- queue for orders the offline sync flagged. Additive only; no rows are
-- backfilled or rewritten.

-- The flags a manager acknowledged, who and when. An order is in the queue
-- while "offline_flags" holds a flag that is not in "offline_reviewed_flags".
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_reviewed_flags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_reviewed_at" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_reviewed_by" TEXT;

