-- QR anti-abuse (BE-OO-25..30). A table QR is not a secret: these give staff
-- limits and hints rather than trusting it.
--  * orders.qr_device_hash: HMAC of the device that placed a QR order.
--  * orders.risk_flags: staff hints computed at QR place (never block).
--  * orders.prepay_required: the order must be paid before staff accept it.
--  * tables.qr_paused_at: QR ordering paused after three spam rejects in an hour.
--  * qr_blocks: devices / phones (hashed) rejected as spam, for 30 days.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "qr_device_hash" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "risk_flags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "prepay_required" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_qr_device_hash_idx" ON "orders"("restaurant_id", "qr_device_hash");

ALTER TABLE "tables" ADD COLUMN IF NOT EXISTS "qr_paused_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "qr_blocks" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value_hash" TEXT NOT NULL,
    "order_id" TEXT,
    "created_by" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "qr_blocks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "qr_blocks_restaurant_id_kind_value_hash_key" ON "qr_blocks"("restaurant_id", "kind", "value_hash");
CREATE INDEX IF NOT EXISTS "qr_blocks_restaurant_id_expires_at_idx" ON "qr_blocks"("restaurant_id", "expires_at");
DO $$ BEGIN
  ALTER TABLE "qr_blocks" ADD CONSTRAINT "qr_blocks_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
