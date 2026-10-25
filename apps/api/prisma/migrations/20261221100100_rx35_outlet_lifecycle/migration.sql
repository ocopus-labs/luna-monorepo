-- RX-35 "F3 outlet lifecycle" (retail-erp-plan §6 lane B; franchise-plan
-- §2.2, §4). Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- franchise_invites (RX-34, empty until now) gains a third kind, `transfer`:
-- a self-serve ownership transfer of one outlet of the franchise to a named
-- account (email, lower-cased), accepted by that account with a code. It
-- carries the outlet in the new `business_id` column (no FK: like the
-- franchise audit rows, an invite is history that may outlive the row's
-- links; acceptance re-reads the business). At most one pending transfer per
-- outlet (partial unique index, in the drift allowlist).
--
-- The existing retention rule (purged 90 days after an invite can no longer
-- be accepted) and staff erasure (pending invites to the address revoked,
-- the address redacted) already cover the new kind: both key on
-- status/expiry and email, not on kind.
--
-- Additive: one nullable column, two CHECK swaps and one index on an empty
-- or near-empty table. Rollback: DROP INDEX
-- franchise_invites_one_pending_transfer; ALTER TABLE franchise_invites DROP
-- CONSTRAINT franchise_invites_transfer_check, DROP COLUMN business_id; put
-- back the RX-34 kind CHECK (outlet, member). Not applied to staging/prod by
-- this PR.

BEGIN;

SET LOCAL lock_timeout = '15s';

-- AlterTable
ALTER TABLE "franchise_invites" ADD COLUMN "business_id" TEXT;

ALTER TABLE "franchise_invites" DROP CONSTRAINT "franchise_invites_kind_check";
ALTER TABLE "franchise_invites" ADD CONSTRAINT "franchise_invites_kind_check"
  CHECK ("kind" IN ('outlet', 'member', 'transfer'));

ALTER TABLE "franchise_invites" ADD CONSTRAINT "franchise_invites_transfer_check"
  CHECK ("kind" <> 'transfer'
         OR ("code_hash" IS NOT NULL AND "email" IS NOT NULL AND "business_id" IS NOT NULL));

-- CreateIndex (partial: Prisma 7 has no syntax for it; drift allowlist)
CREATE UNIQUE INDEX "franchise_invites_one_pending_transfer"
  ON "franchise_invites" ("business_id")
  WHERE "kind" = 'transfer' AND "status" = 'pending';

COMMIT;
