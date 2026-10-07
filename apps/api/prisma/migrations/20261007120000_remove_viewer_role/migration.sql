-- Remove the business VIEWER role (product decision 2026-10-07).
--
-- 1. Existing `viewer` memberships become `staff`. Their stored permission list
--    was the viewer default list (seeded at membership creation), so it is
--    cleared: an empty list means "the role's defaults", i.e. staff defaults.
--    NOTE: staff can create/update/complete orders and reach the payment
--    routes, so this widens what those members can do.
UPDATE "business_users"
SET "role" = 'staff', "permissions" = '{}', "updated_at" = NOW()
WHERE "role" = 'viewer';

-- 2. Drop VIEWER from the (dead, unused by any column) "UserRole" enum.
--    Postgres cannot drop an enum value, so swap the type. No column or column
--    default references "UserRole" today; the DO block alters any that would,
--    so the swap stays correct if one is added before this runs.
CREATE TYPE "UserRole_new" AS ENUM ('OWNER', 'MANAGER', 'STAFF', 'ACCOUNTANT');

DO $$
DECLARE
  col record;
BEGIN
  FOR col IN
    SELECT c.table_schema, c.table_name, c.column_name, c.column_default
    FROM information_schema.columns c
    WHERE c.udt_name = 'UserRole'
  LOOP
    IF col.column_default IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I DROP DEFAULT',
        col.table_schema, col.table_name, col.column_name);
    END IF;
    EXECUTE format(
      'UPDATE %I.%I SET %I = ''STAFF'' WHERE %I::text = ''VIEWER''',
      col.table_schema, col.table_name, col.column_name, col.column_name);
    EXECUTE format(
      'ALTER TABLE %I.%I ALTER COLUMN %I TYPE "UserRole_new" USING (%I::text::"UserRole_new")',
      col.table_schema, col.table_name, col.column_name, col.column_name);
    IF col.column_default IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I SET DEFAULT %s',
        col.table_schema, col.table_name, col.column_name,
        replace(col.column_default, '"UserRole"', '"UserRole_new"'));
    END IF;
  END LOOP;
END $$;

DROP TYPE "UserRole";
ALTER TYPE "UserRole_new" RENAME TO "UserRole";
