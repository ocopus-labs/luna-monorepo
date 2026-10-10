-- 20261023110000_subscription_refunds shipped empty (BEGIN; COMMIT;), so the
-- `subscription_refunds` ledger behind the SubscriptionRefund model was never
-- created by any migration, not even on the dev DB that recorded it applied.
-- That migration is left untouched (it may already be recorded as applied);
-- this one creates the table, idempotently, so it is a no-op wherever the
-- table was created by hand. Found by the fresh-DB drift check (db:check-drift).
-- Hand-authored. NOT applied to staging/prod here.

CREATE TABLE IF NOT EXISTS "subscription_refunds" (
    "id" TEXT NOT NULL,
    "dodo_refund_id" TEXT NOT NULL,
    "dodo_payment_id" TEXT NOT NULL,
    "payment_id" TEXT,
    "restaurant_id" TEXT,
    "amount_paise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "refunded_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "subscription_refunds_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "subscription_refunds_dodo_refund_id_key" ON "subscription_refunds"("dodo_refund_id");
CREATE INDEX IF NOT EXISTS "subscription_refunds_dodo_payment_id_idx" ON "subscription_refunds"("dodo_payment_id");
CREATE INDEX IF NOT EXISTS "subscription_refunds_restaurant_id_refunded_at_idx" ON "subscription_refunds"("restaurant_id", "refunded_at");
CREATE INDEX IF NOT EXISTS "subscription_refunds_refunded_at_idx" ON "subscription_refunds"("refunded_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'subscription_refunds_payment_id_fkey'
  ) THEN
    ALTER TABLE "subscription_refunds"
      ADD CONSTRAINT "subscription_refunds_payment_id_fkey"
      FOREIGN KEY ("payment_id") REFERENCES "subscription_payments"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
