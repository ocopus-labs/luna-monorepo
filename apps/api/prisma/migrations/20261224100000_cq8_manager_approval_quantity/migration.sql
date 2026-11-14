-- CQ-8: a void_after_kot approval for part of a line names the units it
-- approves (1 of 4 naan). NULL = the whole line (and every other action).
ALTER TABLE "manager_approvals" ADD COLUMN "approved_quantity" INTEGER;

ALTER TABLE "manager_approvals"
  ADD CONSTRAINT "manager_approvals_approved_quantity_check"
  CHECK ("approved_quantity" IS NULL OR "approved_quantity" > 0);
