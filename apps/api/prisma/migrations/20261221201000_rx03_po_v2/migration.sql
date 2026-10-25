-- RX-03 purchase orders v2 (retail-erp-plan §6 lane A): lines by catalog
-- variant (resolved to the outlet's stock item through the variant's stock
-- link), per-line HSN and GST rate, the GST heads (CGST + SGST for an
-- intra-state purchase, IGST for an inter-state one, decided on the server
-- from the supplier's state and the outlet's), and owner approval above a
-- threshold. Hand-authored (dev DB drift: never `prisma migrate dev`); the
-- column statements are what `prisma7 migrate diff` generates for the
-- models, plus SQL-only CHECKs and the backfill.
--
-- Every new column is nullable or has a constant default, so ADD COLUMN is a
-- catalog-only change. The backfill sets the taxable value of every existing
-- line and order to what it already was (quantity x price, half-up to the
-- paisa, which is how `total_amount` was summed), so existing orders keep
-- their totals with zero tax. Purchase-order tables are small (tens to
-- hundreds of rows a business). The CHECKs are added NOT VALID and then
-- validated after the backfill.
--
-- Additive. Rollback = DROP the CHECKs and the new columns.
-- Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "approval_requested_at" TIMESTAMPTZ(3),
ADD COLUMN     "approval_requested_by" TEXT,
ADD COLUMN     "approved_at" TIMESTAMPTZ(3),
ADD COLUMN     "approved_by" TEXT,
ADD COLUMN     "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "place_of_supply" TEXT,
ADD COLUMN     "rejected_at" TIMESTAMPTZ(3),
ADD COLUMN     "rejected_by" TEXT,
ADD COLUMN     "rejection_note" TEXT,
ADD COLUMN     "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "supplier_state_code" TEXT,
ADD COLUMN     "supply_type" TEXT,
ADD COLUMN     "taxable_amount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "purchase_order_items" ADD COLUMN     "catalog_item_id" TEXT,
ADD COLUMN     "cgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "gst_rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
ADD COLUMN     "hsn_code" TEXT,
ADD COLUMN     "igst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "sgst_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "taxable_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "variant_id" TEXT;

-- Backfill: the taxable value is what the line and the order already were.
UPDATE "purchase_order_items"
   SET "taxable_value" = round("quantity" * "unit_price", 2);
UPDATE "purchase_orders"
   SET "taxable_amount" = "total_amount";

-- SQL-only CHECKs (the service computes and validates first; these hold the line).
ALTER TABLE "purchase_order_items"
  ADD CONSTRAINT "purchase_order_items_gst_rate_check"
    CHECK ("gst_rate" >= 0 AND "gst_rate" <= 100) NOT VALID,
  ADD CONSTRAINT "purchase_order_items_hsn_code_check"
    CHECK ("hsn_code" IS NULL OR "hsn_code" ~ '^[0-9]{4,8}$') NOT VALID,
  ADD CONSTRAINT "purchase_order_items_tax_heads_check"
    CHECK ("taxable_value" >= 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0 AND "cgst_amount" = "sgst_amount"
           AND ("igst_amount" = 0 OR "cgst_amount" = 0)) NOT VALID,
  -- A variant line always names its catalog item.
  ADD CONSTRAINT "purchase_order_items_variant_check"
    CHECK ("variant_id" IS NULL OR "catalog_item_id" IS NOT NULL) NOT VALID;

ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "purchase_orders_supply_type_check"
    CHECK ("supply_type" IS NULL OR "supply_type" IN ('intra', 'inter')) NOT VALID,
  ADD CONSTRAINT "purchase_orders_place_of_supply_check"
    CHECK ("place_of_supply" IS NULL OR "place_of_supply" ~ '^[0-9]{2}$') NOT VALID,
  ADD CONSTRAINT "purchase_orders_supplier_state_code_check"
    CHECK ("supplier_state_code" IS NULL OR "supplier_state_code" ~ '^[0-9]{2}$') NOT VALID,
  -- The order total is its taxable value plus its GST heads, to the paisa.
  ADD CONSTRAINT "purchase_orders_tax_heads_check"
    CHECK ("taxable_amount" >= 0 AND "cgst_amount" >= 0 AND "sgst_amount" >= 0
           AND "igst_amount" >= 0
           AND ("igst_amount" = 0 OR ("cgst_amount" = 0 AND "sgst_amount" = 0))
           AND "total_amount" = "taxable_amount" + "cgst_amount" + "sgst_amount" + "igst_amount") NOT VALID;

ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_gst_rate_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_hsn_code_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_tax_heads_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_variant_check";
ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_supply_type_check";
ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_place_of_supply_check";
ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_supplier_state_code_check";
ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_tax_heads_check";
