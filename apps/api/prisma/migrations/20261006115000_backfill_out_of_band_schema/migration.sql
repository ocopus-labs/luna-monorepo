-- Backfill the schema that reached real databases outside the migration
-- history (`prisma db push`, April 2026) and was never captured in a
-- migration. Without it `prisma migrate deploy` on an empty database fails at
-- 20261006120000_one_delivery_per_order ("relation deliveries does not
-- exist"). The shapes below are the schema as of that migration's parent
-- commit, so the later migrations (one delivery per order, delivery
-- location, waitlist table, clock, inventory core/purchasing) transform them
-- exactly as they transformed the real databases.
--
-- Existing databases (dev, staging, prod) already have every object here.
-- This migration sorts before migrations they have already applied, so
-- `migrate deploy` applies it there as a new migration, and it must be a
-- no-op:
--   * each table, with its indexes, is created only when the table is
--     missing; foreign keys are added only to tables created here, so a
--     constraint a later migration replaced (purchase_order_items, deliveries
--     order index) is never re-added;
--   * columns use ADD COLUMN IF NOT EXISTS, indexes IF NOT EXISTS;
--   * the order_items_rel rename only runs while the old column names exist.
-- accounting_exports is not here: 20261013100000_order_invoiced_at creates it.

-- ── 1. Tables ───────────────────────────────────────────────────────────
DO $$
DECLARE
  created TEXT[] := ARRAY[]::TEXT[];
BEGIN
  -- device_tokens
  IF to_regclass('public.device_tokens') IS NULL THEN
    CREATE TABLE "device_tokens" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "token" TEXT NOT NULL,
        "platform" TEXT NOT NULL,
        "active" BOOLEAN NOT NULL DEFAULT true,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "device_tokens_restaurant_id_idx" ON "device_tokens"("restaurant_id");
    CREATE INDEX "device_tokens_user_id_idx" ON "device_tokens"("user_id");
    CREATE UNIQUE INDEX "device_tokens_user_id_token_key" ON "device_tokens"("user_id", "token");
    created := created || 'device_tokens'::TEXT;
  END IF;

  -- notification_logs
  IF to_regclass('public.notification_logs') IS NULL THEN
    CREATE TABLE "notification_logs" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "recipient_id" TEXT,
        "type" TEXT NOT NULL,
        "channel" TEXT NOT NULL,
        "recipient" TEXT NOT NULL,
        "subject" TEXT,
        "body" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "error" TEXT,
        "metadata" JSONB,
        "sent_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "notification_logs_restaurant_id_type_idx" ON "notification_logs"("restaurant_id", "type");
    CREATE INDEX "notification_logs_restaurant_id_status_idx" ON "notification_logs"("restaurant_id", "status");
    CREATE INDEX "notification_logs_recipient_id_idx" ON "notification_logs"("recipient_id");
    CREATE INDEX "notification_logs_created_at_idx" ON "notification_logs"("created_at" DESC);
    created := created || 'notification_logs'::TEXT;
  END IF;

  -- receipt_deliveries
  IF to_regclass('public.receipt_deliveries') IS NULL THEN
    CREATE TABLE "receipt_deliveries" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "order_id" TEXT NOT NULL,
        "payment_id" TEXT,
        "channel" TEXT NOT NULL,
        "recipient" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "error" TEXT,
        "sent_at" TIMESTAMP(3),
        "created_by" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "receipt_deliveries_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "receipt_deliveries_restaurant_id_order_id_idx" ON "receipt_deliveries"("restaurant_id", "order_id");
    CREATE INDEX "receipt_deliveries_status_idx" ON "receipt_deliveries"("status");
    created := created || 'receipt_deliveries'::TEXT;
  END IF;

  -- shift_templates
  IF to_regclass('public.shift_templates') IS NULL THEN
    CREATE TABLE "shift_templates" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "start_time" TEXT NOT NULL,
        "end_time" TEXT NOT NULL,
        "break_minutes" INTEGER NOT NULL DEFAULT 0,
        "color" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "shift_templates_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "shift_templates_restaurant_id_idx" ON "shift_templates"("restaurant_id");
    created := created || 'shift_templates'::TEXT;
  END IF;

  -- shifts
  IF to_regclass('public.shifts') IS NULL THEN
    CREATE TABLE "shifts" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "business_user_id" TEXT NOT NULL,
        "template_id" TEXT,
        "date" DATE NOT NULL,
        "start_time" TEXT NOT NULL,
        "end_time" TEXT NOT NULL,
        "break_minutes" INTEGER NOT NULL DEFAULT 0,
        "status" TEXT NOT NULL DEFAULT 'scheduled',
        "notes" TEXT,
        "created_by" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "shifts_restaurant_id_date_idx" ON "shifts"("restaurant_id", "date");
    CREATE INDEX "shifts_business_user_id_date_idx" ON "shifts"("business_user_id", "date");
    CREATE INDEX "shifts_restaurant_id_business_user_id_date_idx" ON "shifts"("restaurant_id", "business_user_id", "date");
    created := created || 'shifts'::TEXT;
  END IF;

  -- leave_requests
  IF to_regclass('public.leave_requests') IS NULL THEN
    CREATE TABLE "leave_requests" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "business_user_id" TEXT NOT NULL,
        "type" TEXT NOT NULL,
        "start_date" DATE NOT NULL,
        "end_date" DATE NOT NULL,
        "reason" TEXT,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "approved_by" TEXT,
        "approved_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "leave_requests_restaurant_id_status_idx" ON "leave_requests"("restaurant_id", "status");
    CREATE INDEX "leave_requests_business_user_id_start_date_idx" ON "leave_requests"("business_user_id", "start_date");
    created := created || 'leave_requests'::TEXT;
  END IF;

  -- overtime_logs
  IF to_regclass('public.overtime_logs') IS NULL THEN
    CREATE TABLE "overtime_logs" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "business_user_id" TEXT NOT NULL,
        "shift_id" TEXT NOT NULL,
        "extra_minutes" INTEGER NOT NULL,
        "rate" DECIMAL(10,2),
        "approved" BOOLEAN NOT NULL DEFAULT false,
        "approved_by" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "overtime_logs_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "overtime_logs_shift_id_key" ON "overtime_logs"("shift_id");
    CREATE INDEX "overtime_logs_restaurant_id_idx" ON "overtime_logs"("restaurant_id");
    CREATE INDEX "overtime_logs_business_user_id_idx" ON "overtime_logs"("business_user_id");
    created := created || 'overtime_logs'::TEXT;
  END IF;

  -- waitlist_entries
  IF to_regclass('public.waitlist_entries') IS NULL THEN
    CREATE TABLE "waitlist_entries" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "customer_name" TEXT NOT NULL,
        "customer_phone" TEXT,
        "party_size" INTEGER NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'waiting',
        "position" INTEGER NOT NULL,
        "estimated_wait_minutes" INTEGER,
        "tracking_token" TEXT NOT NULL,
        "notes" TEXT,
        "notified_at" TIMESTAMP(3),
        "seated_at" TIMESTAMP(3),
        "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "waitlist_entries_tracking_token_key" ON "waitlist_entries"("tracking_token");
    CREATE INDEX "waitlist_entries_restaurant_id_status_idx" ON "waitlist_entries"("restaurant_id", "status");
    CREATE INDEX "waitlist_entries_tracking_token_idx" ON "waitlist_entries"("tracking_token");
    CREATE INDEX "waitlist_entries_restaurant_id_position_idx" ON "waitlist_entries"("restaurant_id", "position");
    created := created || 'waitlist_entries'::TEXT;
  END IF;

  -- delivery_drivers
  IF to_regclass('public.delivery_drivers') IS NULL THEN
    CREATE TABLE "delivery_drivers" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "phone" TEXT NOT NULL,
        "vehicle_type" TEXT,
        "status" TEXT NOT NULL DEFAULT 'offline',
        "is_active" BOOLEAN NOT NULL DEFAULT true,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "delivery_drivers_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "delivery_drivers_restaurant_id_status_idx" ON "delivery_drivers"("restaurant_id", "status");
    created := created || 'delivery_drivers'::TEXT;
  END IF;

  -- delivery_zones
  IF to_regclass('public.delivery_zones') IS NULL THEN
    CREATE TABLE "delivery_zones" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "polygon" JSONB NOT NULL,
        "delivery_fee" DECIMAL(10,2) NOT NULL,
        "min_order_amount" DECIMAL(10,2) NOT NULL,
        "estimated_minutes" INTEGER NOT NULL,
        "is_active" BOOLEAN NOT NULL DEFAULT true,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "delivery_zones_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "delivery_zones_restaurant_id_idx" ON "delivery_zones"("restaurant_id");
    created := created || 'delivery_zones'::TEXT;
  END IF;

  -- deliveries
  IF to_regclass('public.deliveries') IS NULL THEN
    CREATE TABLE "deliveries" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "order_id" TEXT NOT NULL,
        "driver_id" TEXT,
        "zone_id" TEXT,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "customer_address" TEXT NOT NULL,
        "customer_phone" TEXT NOT NULL,
        "customer_name" TEXT,
        "delivery_fee" DECIMAL(10,2) NOT NULL,
        "estimated_minutes" INTEGER,
        "tracking_token" TEXT NOT NULL,
        "notes" TEXT,
        "assigned_at" TIMESTAMP(3),
        "picked_up_at" TIMESTAMP(3),
        "delivered_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "deliveries_tracking_token_key" ON "deliveries"("tracking_token");
    CREATE INDEX "deliveries_restaurant_id_status_idx" ON "deliveries"("restaurant_id", "status");
    CREATE INDEX "deliveries_driver_id_status_idx" ON "deliveries"("driver_id", "status");
    CREATE INDEX "deliveries_tracking_token_idx" ON "deliveries"("tracking_token");
    CREATE INDEX "deliveries_order_id_idx" ON "deliveries"("order_id");
    created := created || 'deliveries'::TEXT;
  END IF;

  -- purchase_orders
  IF to_regclass('public.purchase_orders') IS NULL THEN
    CREATE TABLE "purchase_orders" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "supplier_id" TEXT NOT NULL,
        "order_number" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'draft',
        "order_date" DATE NOT NULL,
        "expected_date" DATE,
        "total_amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
        "notes" TEXT,
        "created_by" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,

        CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "purchase_orders_order_number_key" ON "purchase_orders"("order_number");
    CREATE INDEX "purchase_orders_restaurant_id_status_idx" ON "purchase_orders"("restaurant_id", "status");
    CREATE INDEX "purchase_orders_order_date_idx" ON "purchase_orders"("order_date" DESC);
    created := created || 'purchase_orders'::TEXT;
  END IF;

  -- purchase_order_items
  IF to_regclass('public.purchase_order_items') IS NULL THEN
    CREATE TABLE "purchase_order_items" (
        "id" TEXT NOT NULL,
        "purchase_order_id" TEXT NOT NULL,
        "inventory_item_id" TEXT NOT NULL,
        "quantity" DECIMAL(10,3) NOT NULL,
        "unit_price" DECIMAL(10,2) NOT NULL,
        "received_quantity" DECIMAL(10,3) NOT NULL DEFAULT 0,

        CONSTRAINT "purchase_order_items_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "purchase_order_items_purchase_order_id_idx" ON "purchase_order_items"("purchase_order_id");
    created := created || 'purchase_order_items'::TEXT;
  END IF;

  -- auto_reorder_rules
  IF to_regclass('public.auto_reorder_rules') IS NULL THEN
    CREATE TABLE "auto_reorder_rules" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "inventory_item_id" TEXT NOT NULL,
        "reorder_point" DECIMAL(10,3) NOT NULL,
        "reorder_quantity" DECIMAL(10,3) NOT NULL,
        "enabled" BOOLEAN NOT NULL DEFAULT true,

        CONSTRAINT "auto_reorder_rules_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "auto_reorder_rules_restaurant_id_inventory_item_id_key" ON "auto_reorder_rules"("restaurant_id", "inventory_item_id");
    created := created || 'auto_reorder_rules'::TEXT;
  END IF;

  -- sales_forecasts
  IF to_regclass('public.sales_forecasts') IS NULL THEN
    CREATE TABLE "sales_forecasts" (
        "id" TEXT NOT NULL,
        "restaurant_id" TEXT NOT NULL,
        "date" DATE NOT NULL,
        "predicted_revenue" DECIMAL(12,2) NOT NULL,
        "predicted_orders" INTEGER NOT NULL,
        "confidence" DECIMAL(3,2) NOT NULL,
        "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "sales_forecasts_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "sales_forecasts_restaurant_id_date_idx" ON "sales_forecasts"("restaurant_id", "date");
    CREATE UNIQUE INDEX "sales_forecasts_restaurant_id_date_key" ON "sales_forecasts"("restaurant_id", "date");
    created := created || 'sales_forecasts'::TEXT;
  END IF;

  -- Foreign keys, only on the tables created above (so a constraint a later
  -- migration dropped on purpose is never re-added to an existing database).
  IF 'device_tokens' = ANY(created) THEN
    ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'device_tokens' = ANY(created) THEN
    ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'notification_logs' = ANY(created) THEN
    ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'receipt_deliveries' = ANY(created) THEN
    ALTER TABLE "receipt_deliveries" ADD CONSTRAINT "receipt_deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'receipt_deliveries' = ANY(created) THEN
    ALTER TABLE "receipt_deliveries" ADD CONSTRAINT "receipt_deliveries_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'shift_templates' = ANY(created) THEN
    ALTER TABLE "shift_templates" ADD CONSTRAINT "shift_templates_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'shifts' = ANY(created) THEN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'shifts' = ANY(created) THEN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_business_user_id_fkey" FOREIGN KEY ("business_user_id") REFERENCES "business_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'shifts' = ANY(created) THEN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "shift_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF 'leave_requests' = ANY(created) THEN
    ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'leave_requests' = ANY(created) THEN
    ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_business_user_id_fkey" FOREIGN KEY ("business_user_id") REFERENCES "business_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'overtime_logs' = ANY(created) THEN
    ALTER TABLE "overtime_logs" ADD CONSTRAINT "overtime_logs_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'overtime_logs' = ANY(created) THEN
    ALTER TABLE "overtime_logs" ADD CONSTRAINT "overtime_logs_business_user_id_fkey" FOREIGN KEY ("business_user_id") REFERENCES "business_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'overtime_logs' = ANY(created) THEN
    ALTER TABLE "overtime_logs" ADD CONSTRAINT "overtime_logs_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'waitlist_entries' = ANY(created) THEN
    ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'delivery_drivers' = ANY(created) THEN
    ALTER TABLE "delivery_drivers" ADD CONSTRAINT "delivery_drivers_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'delivery_zones' = ANY(created) THEN
    ALTER TABLE "delivery_zones" ADD CONSTRAINT "delivery_zones_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'deliveries' = ANY(created) THEN
    ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'deliveries' = ANY(created) THEN
    ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF 'deliveries' = ANY(created) THEN
    ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "delivery_drivers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF 'deliveries' = ANY(created) THEN
    ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "delivery_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF 'purchase_orders' = ANY(created) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'purchase_order_items' = ANY(created) THEN
    ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'purchase_order_items' = ANY(created) THEN
    ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF 'auto_reorder_rules' = ANY(created) THEN
    ALTER TABLE "auto_reorder_rules" ADD CONSTRAINT "auto_reorder_rules_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF 'auto_reorder_rules' = ANY(created) THEN
    ALTER TABLE "auto_reorder_rules" ADD CONSTRAINT "auto_reorder_rules_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF 'sales_forecasts' = ANY(created) THEN
    ALTER TABLE "sales_forecasts" ADD CONSTRAINT "sales_forecasts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ── 2. Columns on existing tables ───────────────────────────────────────
-- Barcode scanning (inventory).
ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "barcode" TEXT;
ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "barcode_format" TEXT;
CREATE INDEX IF NOT EXISTS "inventory_items_barcode_idx" ON "inventory_items"("barcode");

-- GST e-invoice / e-way bill fields on orders.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "irn" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "irn_generated_at" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "eway_bill_number" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "einvoice_status" TEXT;

-- order_items_rel: 20260408000006 created unit_price/total_price, but the
-- model has no @map on these fields, so the client reads "unitPrice" and
-- "totalPrice" (db push dropped and re-added them on real databases). Rename
-- in place, which also keeps any rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'order_items_rel' AND column_name = 'unit_price')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'order_items_rel' AND column_name = 'unitPrice') THEN
    ALTER TABLE "order_items_rel" RENAME COLUMN "unit_price" TO "unitPrice";
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'order_items_rel' AND column_name = 'total_price')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'order_items_rel' AND column_name = 'totalPrice') THEN
    ALTER TABLE "order_items_rel" RENAME COLUMN "total_price" TO "totalPrice";
  END IF;
END $$;
