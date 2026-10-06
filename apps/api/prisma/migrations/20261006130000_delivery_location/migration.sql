-- BE-24: the customer's map pin on the delivery (decision 2026-10-06), so the
-- board can open the exact point in maps. NULL for deliveries without a pin.
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "latitude" DOUBLE PRECISION;
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "longitude" DOUBLE PRECISION;
