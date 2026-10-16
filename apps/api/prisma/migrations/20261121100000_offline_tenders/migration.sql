-- OFF-06 (offline-write-brief §8): offline tenders, UPI to verify, the
-- drawer's late cash and the heartbeat's unsent count. Additive: no rows are
-- written.
--
-- payments.verification: 'manual' (card on a standalone terminal taken
-- offline), 'unverified' (UPI on a static QR taken offline), 'verified',
-- 'disputed' (marked not received: the order's balance is a receivable
-- again). Null for every other payment.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "verification" TEXT;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_verification_check"
    CHECK ("verification" IS NULL OR "verification" IN ('manual', 'unverified', 'verified', 'disputed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "payments_restaurant_id_verification_idx" ON "payments"("restaurant_id", "verification");

-- devices: unsent outbox commands reported with the heartbeat, and when.
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "outbox_pending" INTEGER;
ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "outbox_pending_at" TIMESTAMP(3);
