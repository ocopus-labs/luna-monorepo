-- CHECK constraints for data integrity

-- Prevent negative inventory stock
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_current_stock_check" CHECK ("current_stock" >= 0);

-- Prevent negative minimum stock
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_minimum_stock_check" CHECK ("minimum_stock" >= 0);

-- Prevent negative payment amounts
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_check" CHECK ("amount" >= 0);

-- Prevent negative refund amounts
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_check" CHECK ("amount" >= 0);

-- Composite indexes for soft-delete queries (orders)
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_deleted_at_created_at_idx"
  ON "orders" ("restaurant_id", "deleted_at", "created_at" DESC);

-- Composite index for order status + restaurant (common query)
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_status_idx"
  ON "orders" ("restaurant_id", "status");

-- Index on sessions for auth lookups
CREATE INDEX IF NOT EXISTS "sessions_user_id_idx" ON "sessions" ("user_id");

-- Index on accounts for OAuth lookups
CREATE UNIQUE INDEX IF NOT EXISTS "accounts_user_id_provider_id_key"
  ON "accounts" ("user_id", "provider_id");
