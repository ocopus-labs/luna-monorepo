-- Rollback for 20261221300500_rx31b_void_customer_receipts (by hand only).
-- Voided receipts would count again: only roll back before any void.
ALTER TABLE "customer_receipts" DROP CONSTRAINT IF EXISTS "customer_receipts_void_check";
ALTER TABLE "customer_receipts" DROP COLUMN IF EXISTS "void_reason",
  DROP COLUMN IF EXISTS "voided_at",
  DROP COLUMN IF EXISTS "voided_by";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261221300500_rx31b_void_customer_receipts';
