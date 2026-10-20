-- QA P0-5: tips get their own column on payments, outside `amount` (so
-- outside sales, GST and the order balance). Additive: existing rows read 0
-- here and keep their tip in receipt->>'tipAmount', which the readers fall
-- back to. No row is rewritten.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "tip_amount" DECIMAL(10,2) NOT NULL DEFAULT 0;
