-- QA-6 P1-3: the guest account that placed an online order, as a column
-- (additive, nullable). The account's orders, hub, reviews and reorder read
-- it; the per-business customer link is untouched.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "end_customer_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_end_customer_id_fkey'
  ) THEN
    ALTER TABLE "orders"
      ADD CONSTRAINT "orders_end_customer_id_fkey"
      FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id")
      ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;

-- Backfill from the readable JSON key every signed-in checkout already wrote
-- (`customer_info.endCustomerId`, never sealed), only for accounts that exist.
UPDATE "orders" o
SET "end_customer_id" = o."customer_info"->>'endCustomerId'
WHERE o."end_customer_id" IS NULL
  AND jsonb_typeof(o."customer_info") = 'object'
  AND o."customer_info" ? 'endCustomerId'
  AND jsonb_typeof(o."customer_info"->'endCustomerId') = 'string'
  AND EXISTS (
    SELECT 1 FROM "end_customers" ec
    WHERE ec."id" = o."customer_info"->>'endCustomerId'
  );

ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_end_customer_id_fkey";

-- Production: build this one CONCURRENTLY by hand before deploying (as for
-- 20261124100000_outbox_pending_index); IF NOT EXISTS then skips it here.
CREATE INDEX IF NOT EXISTS "orders_end_customer_id_created_at_idx"
  ON "orders"("end_customer_id", "created_at" DESC);
