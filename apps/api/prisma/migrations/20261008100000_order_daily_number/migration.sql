-- BE-ORD-11 / BE-POS-09: a short daily order number per business, restarting
-- at the start of each business-timezone day. Assigned inside the order-create
-- transaction from `order_day_counters`; unique per (business, day). Existing
-- orders keep NULL (clients fall back to the order number's last part).
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "daily_number" INTEGER;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "business_day" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "orders_restaurant_id_business_day_daily_number_key"
  ON "orders"("restaurant_id", "business_day", "daily_number");

CREATE TABLE IF NOT EXISTS "order_day_counters" (
    "restaurant_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_day_counters_pkey" PRIMARY KEY ("restaurant_id", "day")
);
DO $$ BEGIN
  ALTER TABLE "order_day_counters" ADD CONSTRAINT "order_day_counters_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
