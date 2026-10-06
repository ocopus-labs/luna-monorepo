-- Gateway refunds (ORD-05): a Razorpay/Stripe refund is recorded as a
-- `pending` refunds row before the gateway call and finalised afterwards.
-- Existing rows are local refunds that already happened: default 'completed'.
-- Idempotent (IF NOT EXISTS) so it can be re-applied on a dev DB.
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'completed';
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "gateway" TEXT;
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "gateway_refund_id" TEXT;
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "failure_reason" TEXT;
-- Lease so only one request / reconciler run calls the gateway for a pending row.
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "resume_lease_until" TIMESTAMP(3);
-- Credit-note value of the refund (GST); NULL on older rows = full amount.
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "credit_note_amount" DECIMAL(10,2);

-- NULL keys (local refunds) stay distinct in Postgres.
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_restaurant_id_idempotency_key_key" ON "refunds"("restaurant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "refunds_payment_id_status_idx" ON "refunds"("payment_id", "status");
