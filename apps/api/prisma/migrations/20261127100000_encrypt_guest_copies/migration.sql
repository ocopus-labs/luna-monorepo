-- Compliance PR-2: encrypt every guest copy, plus key versioning.
--
-- Additive only. The guest contact copies (orders.customer_info,
-- orders.delivery_address, payments.customer_info / billing_address,
-- deliveries.customer_phone / customer_address, waitlist_entries.customer_phone,
-- reservations.customer_phone / customer_email, receipt_deliveries.recipient,
-- device_tokens.token) keep their columns: the application now writes
-- field-encrypted values into them, and `scripts/backfill-guest-copies.ts`
-- encrypts the rows written before (idempotent, batched).
--
-- New here: blind indexes beside the sealed phones on reservations and the
-- waitlist (so a guest DSR / phone lookup finds the row without comparing
-- random-IV ciphertext), and a SHA-256 lookup key for the legacy device
-- tokens (the token itself is now ciphertext).

ALTER TABLE "reservations" ADD COLUMN "phone_index" TEXT;
CREATE INDEX "reservations_restaurant_id_phone_index_idx" ON "reservations"("restaurant_id", "phone_index");

ALTER TABLE "waitlist_entries" ADD COLUMN "phone_index" TEXT;
CREATE INDEX "waitlist_entries_restaurant_id_phone_index_idx" ON "waitlist_entries"("restaurant_id", "phone_index");

ALTER TABLE "device_tokens" ADD COLUMN "token_hash" TEXT;
CREATE UNIQUE INDEX "device_tokens_user_id_token_hash_key" ON "device_tokens"("user_id", "token_hash");
