-- AlterTable: add a first-class idempotency key column to payments.
-- Previously the key lived only inside the `receipt` JSON blob and was enforced
-- by a non-atomic findFirst-then-create check, leaving a TOCTOU window where two
-- concurrent requests (double-click / gateway retry) could both insert a payment.
--
-- Existing rows are intentionally NOT backfilled: historical split payments
-- stored the same key on every row of the split, so backfilling would create
-- duplicates and the unique index below would fail to build. Idempotency keys
-- are per-request UUIDs, so retroactive enforcement has no practical value.
ALTER TABLE "payments" ADD COLUMN "idempotency_key" TEXT;

-- CreateIndex: authoritative duplicate guard. Postgres treats NULLs as distinct,
-- so historical rows (NULL), gateway/webhook payments (no key), and the non-first
-- rows of a split payment (key left NULL) are all unaffected.
CREATE UNIQUE INDEX "payments_restaurant_id_idempotency_key_key" ON "payments"("restaurant_id", "idempotency_key");
