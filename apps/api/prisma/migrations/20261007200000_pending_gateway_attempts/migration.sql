-- BE-POS-06 (Q43): the pending gateway attempt per order, on the server, so
-- every device that opens the order sees the "don't charge the customer
-- again" guard. One row per order: `created` when our server makes the Stripe
-- PaymentIntent / Razorpay order, `armed` once the gateway may have taken the
-- money. Cleared automatically on settlement, a definitive failure, full
-- payment or cancellation; a MANAGER+ manual clear is audited.
CREATE TABLE IF NOT EXISTS "pending_gateway_attempts" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "gateway" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "gateway_payment_id" TEXT,
    "gateway_signature" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "state" TEXT NOT NULL DEFAULT 'created',
    "started_by" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "armed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pending_gateway_attempts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "pending_gateway_attempts_order_id_key" ON "pending_gateway_attempts"("order_id");
CREATE INDEX IF NOT EXISTS "pending_gateway_attempts_restaurant_id_reference_idx" ON "pending_gateway_attempts"("restaurant_id", "reference");
DO $$ BEGIN
  ALTER TABLE "pending_gateway_attempts" ADD CONSTRAINT "pending_gateway_attempts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "pending_gateway_attempts" ADD CONSTRAINT "pending_gateway_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
