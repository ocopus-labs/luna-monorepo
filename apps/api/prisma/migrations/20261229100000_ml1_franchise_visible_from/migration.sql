-- ML-1: HQ history from day 1 for a same-owner company's outlets
-- (MULTI-LOCATION-OPTIONS "Decision 2026-11-16", PD-23).
-- Hand-authored, additive.
--
-- 1. `businesses.owner_since`: when the current owner took the business
--    over. An ownership transfer stamps it in its transaction; creation sets
--    it; NULL reads as `created_at`. Backfill: the latest ownership-transfer
--    audit row per business (`business.ownership_transferred`, the
--    self-serve transfer, and `admin.transfer_ownership`, the admin one),
--    else `created_at`.
-- 2. `businesses.franchise_visible_from`: the earliest instant HQ reads at
--    this outlet (sales, books, audit, transfers, stock demand). Cleared
--    with the other franchise columns when an outlet leaves; only franchise
--    members are ever read, and every join writes it afresh. It sits next
--    to `franchise_joined_at`, which keeps meaning "when it joined".
--
-- Rule (also `restampVisibleFrom` in src/lib/franchise/visible-from.ts, the
-- one writer on join and on an ownership change). With
-- floor = GREATEST(created_at, owner_since), the current owner's time:
--   - another owner's outlet (a franchisee, or a co-owner's own business):
--     `franchise_joined_at`, the clip as before;
--   - the franchise owner's own outlet that joined by a join code
--     (relation `franchisee`): GREATEST(franchise_joined_at, floor), i.e.
--     history off, as that consent screen said; the owner can turn it on;
--   - the franchise owner's own outlet otherwise: the floor (history from
--     the day the current owner had it, never a previous owner's time).
-- The read side (`hqScope`) re-checks ownership on every read and never
-- reads the owner's own outlet before the floor, so a stale value can never
-- widen the window.
--
-- No CHECK on purpose: a path that unlinks an outlet without clearing the
-- column (old cleanups, scripts) must not start failing; a stale value
-- outside a franchise is never read.
-- The backfill is idempotent (owner_since only where NULL).
-- Reverse: rollback.sql in this folder.

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "businesses"
  ADD COLUMN "owner_since" TIMESTAMP(3),
  ADD COLUMN "franchise_visible_from" TIMESTAMP(3);

-- backfill:begin
UPDATE "businesses" b
   SET "owner_since" = t."at"
  FROM (
    SELECT a."business_id", max(a."created_at") AS "at"
      FROM "audit_logs" a
     WHERE a."action" IN ('business.ownership_transferred', 'admin.transfer_ownership')
     GROUP BY a."business_id"
  ) t
 WHERE t."business_id" = b."id"
   AND b."owner_since" IS NULL;

UPDATE "businesses"
   SET "owner_since" = "created_at"
 WHERE "owner_since" IS NULL;

UPDATE "businesses" b
   SET "franchise_visible_from" = CASE
         WHEN b."owner_id" <> f."owner_id" THEN b."franchise_joined_at"
         WHEN b."franchise_relation" = 'franchisee'
           THEN GREATEST(b."franchise_joined_at", b."created_at", b."owner_since")
         ELSE GREATEST(b."created_at", b."owner_since")
       END
  FROM "franchises" f
 WHERE f."id" = b."franchise_id";
-- backfill:end

COMMIT;
