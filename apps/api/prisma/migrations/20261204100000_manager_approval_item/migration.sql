-- QA-3 follow-up: a manager's void approval is bound to the line it voids.
-- Additive and nullable: discount and cancel tokens (and every existing row)
-- keep NULL. Tokens live two minutes, so no backfill is needed.
ALTER TABLE "manager_approvals" ADD COLUMN IF NOT EXISTS "item_id" TEXT;
