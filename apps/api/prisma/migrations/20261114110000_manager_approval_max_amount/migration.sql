-- BE-NAT-01 money-path review: a remote approval carries the most it may take
-- off (what the approver saw), and the order routes refuse a larger discount.
-- Additive only; null on the PIN path.
ALTER TABLE "manager_approvals" ADD COLUMN IF NOT EXISTS "max_amount" DECIMAL(10,2);
ALTER TABLE "manager_approval_requests" ADD COLUMN IF NOT EXISTS "subtotal" DECIMAL(10,2);
ALTER TABLE "manager_approval_requests" ADD COLUMN IF NOT EXISTS "max_amount" DECIMAL(10,2);
