-- CQ-11: a remote approval request (BE-NAT-01) can ask for an order action
-- (void_after_kot, cancel_order) as well as a discount. A void names its line
-- and, for part of a line (CQ-8), the units; the claimed token copies both, so
-- the order route's binding (action + order + line + quantity) is unchanged.
-- Additive, nullable: existing discount requests read NULL.
ALTER TABLE "manager_approval_requests" ADD COLUMN "item_id" TEXT;
ALTER TABLE "manager_approval_requests" ADD COLUMN "approved_quantity" INTEGER;

ALTER TABLE "manager_approval_requests"
  ADD CONSTRAINT "manager_approval_requests_approved_quantity_check"
  CHECK ("approved_quantity" IS NULL OR "approved_quantity" > 0);
