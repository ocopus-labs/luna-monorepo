-- Finance phase B, D8 as amended (2026-10-09): owners' expenses are approved
-- as they are added; a manager's expense waits for an owner; a staff
-- member's for any manager or owner. `pending_approver` says who.

ALTER TABLE "expenses" ADD COLUMN "pending_approver" TEXT;

-- 1. Pending expenses an owner added (or the scheduler copied from an
--    owner's repeating expense) are approved by that owner: nobody else was
--    ever going to approve them.
UPDATE "expenses" AS e
SET "status" = 'approved',
    "approved_by" = e."created_by",
    "approved_at" = CURRENT_TIMESTAMP,
    "updated_at" = CURRENT_TIMESTAMP
FROM "business_users" AS bu
WHERE bu."restaurant_id" = e."restaurant_id"
  AND bu."user_id" = e."created_by"
  AND bu."role" IN ('super_admin', 'franchise_owner', 'restaurant_owner')
  AND e."status" = 'pending';

-- 2. The rest of the pending ones: a manager's waits for an owner, anyone
--    else's (staff, former members) for a manager or owner.
UPDATE "expenses" AS e
SET "pending_approver" = CASE
        WHEN EXISTS (
            SELECT 1 FROM "business_users" AS bu
            WHERE bu."restaurant_id" = e."restaurant_id"
              AND bu."user_id" = e."created_by"
              AND bu."role" = 'manager'
        ) THEN 'owner'
        ELSE 'manager_or_owner'
    END
WHERE e."status" = 'pending';
