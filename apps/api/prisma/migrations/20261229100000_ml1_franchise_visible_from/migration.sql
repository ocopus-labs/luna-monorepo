-- ML-1: HQ history from day 1 for a same-owner company's outlets
-- (MULTI-LOCATION-OPTIONS "Decision 2026-11-16", PD-23).
-- Hand-authored, additive.
--
-- `businesses.franchise_visible_from`: the earliest instant HQ reads at this
-- outlet (sales, books, audit, transfers, stock demand). Cleared with the
-- other franchise columns when an outlet leaves; only franchise members are
-- ever read, and every join writes it afresh. It sits next to
-- `franchise_joined_at`, which keeps meaning "when it joined".
--
-- Rule (also `restampVisibleFrom` in src/lib/franchise/visible-from.ts, the
-- one writer on join and on an ownership change):
--   - the outlet's owner is the franchise's owner (`franchises.owner_id`):
--     its full history, `created_at`;
--   - anyone else's outlet (a franchisee, or a co-owner's own business):
--     `franchise_joined_at`, the clip as before.
-- The read side (`hqScope`) re-checks ownership on every read: an outlet
-- whose owner is not the franchise owner is clipped at its join whatever
-- this column says, so a stale value can never widen a franchisee's window.
--
-- Backfill: every current franchise member, by the rule above. A member with
-- no `franchise_joined_at` (not expected) and another owner stays NULL,
-- which reads as the join (or "now"): fail closed.
--
-- A later preset (ML-6, `franchises.kind`) can set this column per company;
-- nothing here depends on how it is chosen.
-- No CHECK on purpose: a path that unlinks an outlet without clearing this
-- column (old cleanups, scripts) must not start failing; a stale value
-- outside a franchise is never read.
-- Reverse: rollback.sql in this folder.

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "businesses" ADD COLUMN "franchise_visible_from" TIMESTAMP(3);

UPDATE "businesses" b
   SET "franchise_visible_from" = CASE
         WHEN b."owner_id" = f."owner_id" THEN b."created_at"
         ELSE b."franchise_joined_at"
       END
  FROM "franchises" f
 WHERE f."id" = b."franchise_id";

COMMIT;
