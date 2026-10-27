-- Rollback for 20261221207000_rx51_central_purchasing (not run by Prisma).
-- Drops the RX-51 tables and columns; brand supplier master rows and
-- allocations are lost (outlet suppliers, POs and transfers stay).
-- Afterwards: DELETE FROM _prisma_migrations WHERE migration_name = '20261221207000_rx51_central_purchasing';
BEGIN;
SET LOCAL lock_timeout = '15s';
DROP TABLE IF EXISTS "purchase_order_transfers";
DROP TABLE IF EXISTS "purchase_order_allocations";
ALTER TABLE "purchase_orders"
  DROP CONSTRAINT IF EXISTS "purchase_orders_allocation_lease_check",
  DROP COLUMN IF EXISTS "allocation_lease_key",
  DROP COLUMN IF EXISTS "allocation_lease_until";
ALTER TABLE "suppliers"
  DROP CONSTRAINT IF EXISTS "suppliers_brand_link_check",
  DROP CONSTRAINT IF EXISTS "suppliers_brand_supplier_id_fkey";
DROP INDEX IF EXISTS "suppliers_brand_supplier_id_idx";
DROP INDEX IF EXISTS "suppliers_business_id_brand_supplier_id_key";
ALTER TABLE "suppliers"
  DROP COLUMN IF EXISTS "brand_supplier_id",
  DROP COLUMN IF EXISTS "brand_version",
  DROP COLUMN IF EXISTS "brand_synced_at";
DROP TABLE IF EXISTS "brand_suppliers";
COMMIT;
