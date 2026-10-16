-- OFF-07 (offline-write-brief §9.1): the role before the last change, so
-- offline replay judges a device-PIN approver by the role they held at the
-- time of capture even when their role changed again afterwards. Additive.
ALTER TABLE "business_users" ADD COLUMN IF NOT EXISTS "previous_role" TEXT;
