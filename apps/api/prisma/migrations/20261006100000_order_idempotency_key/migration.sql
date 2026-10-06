-- BE-01: client idempotency key on order creation (POS, online, QR).
-- A retried create with the same key returns the order the first request
-- made instead of a duplicate. `idempotency_hash` is a SHA-256 of the request
-- body, so reusing a key for a different cart is refused rather than replayed.
-- NULL keys (older clients, internal callers) stay distinct in Postgres.
-- Idempotent (IF NOT EXISTS) so it can be re-applied on a dev DB.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "idempotency_hash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "orders_restaurant_id_idempotency_key_key" ON "orders"("restaurant_id", "idempotency_key");
