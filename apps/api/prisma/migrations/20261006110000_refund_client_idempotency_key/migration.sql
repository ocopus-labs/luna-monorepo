-- BE-ORD-06 / BE-new-FIN-06: client idempotency key on refunds. A retried
-- refund request (e.g. a cash refund whose response was lost) returns the
-- refund the first request recorded instead of recording it twice.
-- `client_key` is the key the client sent; `idempotency_key` stays the
-- server's per-attempt gateway key. `client_key_hash` fingerprints the
-- request (payment, amount, method, reason) so a reused key is refused.
-- NULL keys (rows written before this) stay distinct in Postgres.
-- Idempotent (IF NOT EXISTS) so it can be re-applied on a dev DB.
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "client_key" TEXT;
ALTER TABLE "refunds" ADD COLUMN IF NOT EXISTS "client_key_hash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "refunds_restaurant_id_client_key_key" ON "refunds"("restaurant_id", "client_key");
