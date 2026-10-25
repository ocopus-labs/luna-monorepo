-- RX-08 (retail-ERP plan §6 Lane S): the warehouse business kind.
-- Hand-authored, additive. A warehouse is its own business in the brand
-- (plan §3 / §8 Q4): it holds and moves stock, buys from suppliers and has a
-- GSTIN, but has no POS, guest pages, QR ordering or tables. Those surfaces
-- are closed by the feature registry (`WAREHOUSE_FEATURES` in
-- @ocopus/domain), the capability evaluation and the guest-route guard; this
-- column is the one fact they read.
--
-- - business_kind: 'store' (every existing business; the default) or
--   'warehouse'. A constant default is a metadata-only ALTER on Postgres 11+,
--   so no table rewrite. Set at creation (franchise create-business path
--   only) and never changed by the API.
--
-- The CHECK is SQL-only (not in schema.prisma; `prisma migrate diff` ignores
-- CHECKs, so db:check-drift stays clean).
-- Reverse:
--   ALTER TABLE "businesses" DROP CONSTRAINT "businesses_business_kind_check";
--   ALTER TABLE "businesses" DROP COLUMN "business_kind";

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "businesses"
  ADD COLUMN "business_kind" TEXT NOT NULL DEFAULT 'store';

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_business_kind_check"
    CHECK ("business_kind" IN ('store', 'warehouse'));

COMMIT;
