-- Loyalty review follow-ups.

-- 1. Reversal rows record the earn points they claimed back, separately from
--    the balance actually taken (`points`), so a shortfall (points already
--    spent) is not claimed a second time by the next partial refund.
ALTER TABLE "loyalty_transactions" ADD COLUMN IF NOT EXISTS "claimed_points" INTEGER;

-- Existing reverse rows: claimed what they took.
UPDATE "loyalty_transactions"
SET "claimed_points" = -"points"
WHERE "type" = 'reverse' AND "claimed_points" IS NULL;

-- 2. Refund write timestamp: the loyalty refund-reversal reconciler only reads
--    refunds that changed since its last run (e.g. pending -> completed).
--    Existing rows start at their refund time.
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3);
UPDATE "refunds" SET "updated_at" = "refunded_at" WHERE "updated_at" IS NULL;
ALTER TABLE "refunds" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "refunds" ALTER COLUMN "updated_at" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "refunds_status_updated_at_idx"
  ON "refunds"("status", "updated_at");
