-- Swiggy & Zomato orders on the POS, phase A (AG-02).
--
-- An order a delivery app took is keyed in at the till as
-- `order_source = 'aggregator'` with the app (`channel`) and the app's own
-- order id (`external_order_id`). The server stamps `tax_regime`: `ecom_9_5`
-- when the operator pays the GST under section 9(5) of the CGST Act, so the
-- order carries no output GST and is reported in GSTR-1 Table 14(b);
-- `regular` for every other order (the default, so existing rows are
-- unchanged).
--
-- Self-contained: only new nullable/defaulted columns on "orders", one unique
-- index and a check. Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

BEGIN;

ALTER TABLE "orders"
  ADD COLUMN "channel" TEXT,
  ADD COLUMN "external_order_id" TEXT,
  ADD COLUMN "tax_regime" TEXT NOT NULL DEFAULT 'regular';

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_tax_regime_check"
    CHECK ("tax_regime" IN ('regular', 'ecom_9_5'));

-- One app order is keyed in once per business and app. NULLs are distinct,
-- so every non-app order (channel and id NULL) is unaffected.
CREATE UNIQUE INDEX "orders_restaurant_id_channel_external_order_id_key"
  ON "orders"("restaurant_id", "channel", "external_order_id");

COMMIT;
