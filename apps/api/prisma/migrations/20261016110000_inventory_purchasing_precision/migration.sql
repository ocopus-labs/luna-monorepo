-- Inventory phase C, follow-up to 20261016100000_inventory_purchasing (money-path review).
-- Hand-authored; re-runnable (ALTER TYPE to the same type is a no-op).

-- Supplier prices per purchase unit to 4 dp (₹0.0425 per g would round to
-- ₹0.04 at 2 dp and feed the wrong cost into the average); PO totals and
-- variance % wide enough for any accepted order.
ALTER TABLE "purchase_order_items" ALTER COLUMN "unit_price" TYPE DECIMAL(14,4);
ALTER TABLE "purchase_orders" ALTER COLUMN "total_amount" TYPE DECIMAL(14,2);
ALTER TABLE "purchase_receipt_lines" ALTER COLUMN "unit_cost" TYPE DECIMAL(14,4);
ALTER TABLE "purchase_receipt_lines" ALTER COLUMN "variance_pct" TYPE DECIMAL(9,2);
