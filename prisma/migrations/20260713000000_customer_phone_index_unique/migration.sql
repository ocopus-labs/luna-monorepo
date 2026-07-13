-- Promote the (restaurant_id, phone_index) index from non-unique to UNIQUE so a
-- phone number cannot be duplicated within a business at the DB layer. Under
-- field encryption the `phone` column holds random-IV ciphertext (a different
-- value every time), so the existing UNIQUE(restaurant_id, phone) can never
-- catch a duplicate — the deterministic blind index is the only real dedup key.
-- This closes the last remaining race window (two concurrent creates that both
-- pass the app-level pre-check).
--
-- `phone_index` is NULL for legacy/plaintext rows; PostgreSQL treats NULLs as
-- distinct in a UNIQUE index, so those rows are unaffected and may coexist.
--
-- PRE-APPLY CHECK (run before deploying to an environment with existing data —
-- CREATE UNIQUE INDEX fails if duplicates already exist):
--   SELECT restaurant_id, phone_index, COUNT(*)
--   FROM customers
--   WHERE phone_index IS NOT NULL
--   GROUP BY restaurant_id, phone_index
--   HAVING COUNT(*) > 1;
-- Resolve any rows returned (merge/deactivate duplicates) first.

DROP INDEX "customers_restaurant_id_phone_index_idx";

CREATE UNIQUE INDEX "customers_restaurant_id_phone_index_key" ON "customers"("restaurant_id", "phone_index");
