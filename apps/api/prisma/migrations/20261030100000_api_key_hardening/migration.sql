-- API keys and MCP hardening (ai-assistant-api-keys brief phase C).
--
-- BE-KEY-02: why and when a key stopped working, and who stopped it.
-- BE-KEY-06: `key_prefix` becomes a display prefix only. New keys carry a
--   separate 8-character public id (`pos_k_<id>`) that is not part of the
--   secret, so the unique index (which made the prefix a lookup value and
--   leaked 24 bits of the old keys' secret) is dropped. Lookup stays on
--   `key_hash`.
-- BE-KEY-12: the last caller address, truncated.
--
-- Existing keys: inactive rows are back-filled as `revoked` at their last
-- update, so the list can show a reason and apply the 90-day window (D15).
-- Keys with no expiry are left alone: they keep working, and owners are asked
-- to set one (BE-KEY-14).
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

ALTER TABLE "api_keys"
  ADD COLUMN "revoked_at" TIMESTAMP(3),
  ADD COLUMN "revoked_by_id" TEXT,
  ADD COLUMN "inactive_reason" TEXT,
  ADD COLUMN "last_used_ip" TEXT;

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_inactive_reason_check"
  CHECK ("inactive_reason" IS NULL OR "inactive_reason" IN ('revoked', 'rotated'));

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_revoked_by_id_fkey"
  FOREIGN KEY ("revoked_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX IF EXISTS "api_keys_key_prefix_key";

UPDATE "api_keys"
   SET "inactive_reason" = 'revoked',
       "revoked_at" = "updated_at"
 WHERE "is_active" = false
   AND "inactive_reason" IS NULL;

COMMIT;
