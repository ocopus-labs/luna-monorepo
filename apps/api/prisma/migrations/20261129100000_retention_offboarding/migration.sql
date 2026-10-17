-- Compliance PR-3: retention engine and tenant offboarding.
--
-- 1. The closing state of a deleted business (`restaurants`). `business.delete`
--    still sets status = 'deleted' (every guard and list already refuses it)
--    and now also records when and by whom, and when the closing period ends
--    (RETENTION.businessClosingDays). Until then the owner can cancel and the
--    export routes stay open; after it the offboarding sweep erases guest
--    PII and staff names and stamps `pii_erased_at`. The remaining records
--    are deleted after the invoice term. `legal_hold_until` stops the audit
--    purge and the offboarding of a business while it is in the future.
--    `guest_erase_notice_at`: when the owners were told inactive guests will
--    be erased (restaurant-configurable, off by default; 48 h notice).
--    No row is written: a business deleted before this migration has no
--    closing columns and the sweep reads its closing period from updated_at.
--
-- 2. `device_tokens`: the token is sealed with a random IV since compliance
--    PR-2, so the unique on (user_id, token) can never match two encryptions
--    of one token; lookups and uniqueness use (user_id, token_hash). Dropped.
--    The table itself stays: the legacy FCM endpoints still write it.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "closing_requested_at" TIMESTAMP(3);
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "closing_requested_by" TEXT;
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "closing_source" TEXT;
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "closing_purge_after" TIMESTAMP(3);
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "pii_erased_at" TIMESTAMP(3);
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "legal_hold_until" TIMESTAMP(3);
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "guest_erase_notice_at" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_closing_source_check') THEN
    ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_closing_source_check"
      CHECK ("closing_source" IS NULL OR "closing_source" IN ('owner', 'admin'));
  END IF;
END $$;

DROP INDEX IF EXISTS "device_tokens_user_id_token_key";
