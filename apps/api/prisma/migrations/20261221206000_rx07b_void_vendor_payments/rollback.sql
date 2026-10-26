-- Rollback for 20261221206000_rx07b_void_vendor_payments (by hand only).
-- Voided payments would count again: only roll back before any void.
ALTER TABLE "vendor_payments" DROP CONSTRAINT IF EXISTS "vendor_payments_void_check";
ALTER TABLE "vendor_payments" DROP COLUMN IF EXISTS "void_reason",
  DROP COLUMN IF EXISTS "voided_at",
  DROP COLUMN IF EXISTS "voided_by",
  DROP COLUMN IF EXISTS "voided_by_name";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261221206000_rx07b_void_vendor_payments';
