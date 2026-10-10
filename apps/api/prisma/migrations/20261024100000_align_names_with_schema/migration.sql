-- Align the remaining migration-built objects with schema.prisma, so that
-- `prisma migrate deploy` on an empty database followed by
-- `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma`
-- shows only the DB-only objects listed in prisma/schema-drift-allowlist.sql.
--
-- Every step is guarded (IF EXISTS / old name present and new name absent),
-- so it is safe to re-run and does nothing where the objects already match.
-- On existing databases the dev DB shows what to expect: both indexes are
-- already gone there, and the seven renames run. Renames only touch the
-- catalogue (brief ACCESS EXCLUSIVE lock, no rewrite); constraints and index
-- contents are unchanged.

-- 1. Indexes the schema no longer declares (the dev DB has neither).
--    customers.email holds AES-GCM ciphertext with a random IV, so an index on
--    it never matches; lookups use email_index. orders(restaurant_id, status)
--    is the prefix of two declared indexes.
DROP INDEX IF EXISTS "customers_restaurant_id_email_idx";
DROP INDEX IF EXISTS "orders_restaurant_id_status_idx";

-- 2. Names Prisma derives differently from the ones the migrations used.
--    Two were truncated by Postgres at 63 bytes (Prisma truncates the column
--    part instead); the others were hand-picked short names.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('menu_item_reviews_restaurant_id_menu_item_id_end_customer_id_ke',
       'menu_item_reviews_restaurant_id_menu_item_id_end_customer_i_key'),
      ('stock_transactions_restaurant_id_order_id_order_line_id_invento',
       'stock_transactions_restaurant_id_order_id_order_line_id_inv_idx'),
      ('purchase_receipt_lines_restaurant_id_po_item_idx',
       'purchase_receipt_lines_restaurant_id_purchase_order_item_id_idx')
    ) AS v(old_name, new_name)
  LOOP
    IF to_regclass('public.' || quote_ident(r.old_name)) IS NOT NULL
       AND to_regclass('public.' || quote_ident(r.new_name)) IS NULL THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', r.old_name, r.new_name);
    END IF;
  END LOOP;

  FOR r IN
    SELECT * FROM (VALUES
      ('production_batches', 'production_batches_prep_item_fkey',
       'production_batches_restaurant_id_prep_item_id_fkey'),
      ('purchase_receipt_lines', 'purchase_receipt_lines_inventory_item_fkey',
       'purchase_receipt_lines_restaurant_id_inventory_item_id_fkey'),
      ('purchase_receipt_lines', 'purchase_receipt_lines_po_item_fkey',
       'purchase_receipt_lines_restaurant_id_purchase_order_item_i_fkey'),
      ('purchase_receipt_lines', 'purchase_receipt_lines_receipt_fkey',
       'purchase_receipt_lines_restaurant_id_receipt_id_fkey')
    ) AS v(tbl, old_name, new_name)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_constraint c
               WHERE c.conrelid = to_regclass('public.' || quote_ident(r.tbl))
                 AND c.conname = r.old_name)
       AND NOT EXISTS (SELECT 1 FROM pg_constraint c
               WHERE c.conrelid = to_regclass('public.' || quote_ident(r.tbl))
                 AND c.conname = r.new_name) THEN
      EXECUTE format('ALTER TABLE %I RENAME CONSTRAINT %I TO %I', r.tbl, r.old_name, r.new_name);
    END IF;
  END LOOP;
END $$;
