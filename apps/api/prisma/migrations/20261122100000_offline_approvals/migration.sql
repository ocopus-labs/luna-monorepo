-- OFF-07 (offline-write-brief §9): manager approvals offline.
-- Additive only. When a member's role last changed, so offline replay can
-- tell whether a device-PIN approver was MANAGER+ at the time of capture.
ALTER TABLE "business_users" ADD COLUMN IF NOT EXISTS "role_changed_at" TIMESTAMP(3);
