-- RX-04 goods receipts v2 (retail-erp-plan §6 lane A): a goods receipt (GRN)
-- gets a per-business number, its supplier, the supplier's invoice number and
-- date, landed charges (freight, other) spread over its lines before the
-- weighted average learns the cost, damaged quantities recorded and valued,
-- the ₹ value of a closing line's quantity variance, and an owner's override
-- when the price is above the approved PO price. A receipt can now be direct
-- (from a supplier without a purchase order): its purchase_order_id and its
-- lines' purchase_order_item_id are null. Hand-authored (dev DB drift: never
-- `prisma migrate dev`); the column statements are what `prisma7 migrate
-- diff` generates for the models, plus SQL-only CHECKs and the backfill.
--
-- Every new column is nullable or has a constant default, so ADD COLUMN is a
-- catalog-only change; DROP NOT NULL is too. The backfill numbers existing
-- receipts per business in the order they were received, copies the PO's
-- supplier onto each, and sets goods_value = landed_value = Σ line values
-- (existing receipts had no charges). Receipt tables are small (tens to
-- hundreds of rows a business). CHECKs are added NOT VALID and validated
-- after the backfill.
--
-- Additive. Rollback = DROP the CHECKs, the indexes, the FK and the new
-- columns (and SET NOT NULL again only if no direct receipts exist).
-- Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "purchase_receipts" ADD COLUMN     "cost_override_by" TEXT,
ADD COLUMN     "cost_override_note" TEXT,
ADD COLUMN     "damaged_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "freight_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "goods_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'po',
ADD COLUMN     "landed_basis" TEXT NOT NULL DEFAULT 'value',
ADD COLUMN     "landed_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "number" INTEGER,
ADD COLUMN     "other_charges" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "supplier_id" TEXT,
ADD COLUMN     "supplier_invoice_date" DATE,
ADD COLUMN     "supplier_invoice_no" TEXT,
ALTER COLUMN "purchase_order_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "purchase_receipt_lines" ADD COLUMN     "catalog_item_id" TEXT,
ADD COLUMN     "damaged_qty" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "damaged_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "landed_cost" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "unit" TEXT,
ADD COLUMN     "variance_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "variant_id" TEXT,
ALTER COLUMN "purchase_order_item_id" DROP NOT NULL;

-- Backfill: number per business in receive order; the PO's supplier; values.
UPDATE "purchase_receipts" r
   SET "number" = n.rn
  FROM (SELECT "id", row_number() OVER (PARTITION BY "business_id"
                                        ORDER BY "received_at", "id")::int AS rn
          FROM "purchase_receipts") n
 WHERE r."id" = n."id";
UPDATE "purchase_receipts" r
   SET "supplier_id" = po."supplier_id"
  FROM "purchase_orders" po
 WHERE po."business_id" = r."business_id" AND po."id" = r."purchase_order_id"
   AND r."supplier_id" IS NULL;
UPDATE "purchase_receipts" r
   SET "goods_value" = v.total, "landed_value" = v.total
  FROM (SELECT "business_id", "receipt_id", sum("value") AS total
          FROM "purchase_receipt_lines" GROUP BY "business_id", "receipt_id") v
 WHERE v."business_id" = r."business_id" AND v."receipt_id" = r."id";

ALTER TABLE "purchase_receipts" ALTER COLUMN "number" SET NOT NULL;

-- CreateIndex
CREATE INDEX "purchase_receipts_business_id_received_at_idx" ON "purchase_receipts"("business_id", "received_at" DESC);

-- CreateIndex
CREATE INDEX "purchase_receipts_business_id_supplier_id_idx" ON "purchase_receipts"("business_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_receipts_business_id_number_key" ON "purchase_receipts"("business_id", "number");

-- AddForeignKey
ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_business_id_supplier_id_fkey" FOREIGN KEY ("business_id", "supplier_id") REFERENCES "suppliers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- SQL-only CHECKs (the service computes and validates first; these hold the line).
ALTER TABLE "purchase_receipts"
  -- A PO receipt names its PO; a direct one names none but has a supplier.
  ADD CONSTRAINT "purchase_receipts_kind_check"
    CHECK (("kind" = 'po' AND "purchase_order_id" IS NOT NULL)
        OR ("kind" = 'direct' AND "purchase_order_id" IS NULL AND "supplier_id" IS NOT NULL)) NOT VALID,
  ADD CONSTRAINT "purchase_receipts_landed_basis_check"
    CHECK ("landed_basis" IN ('value', 'qty')) NOT VALID,
  -- What went into stock value is the goods plus the charges, to the paisa.
  ADD CONSTRAINT "purchase_receipts_landed_value_check"
    CHECK ("freight_amount" >= 0 AND "other_charges" >= 0 AND "goods_value" >= 0
           AND "damaged_value" >= 0
           AND "landed_value" = "goods_value" + "freight_amount" + "other_charges") NOT VALID,
  ADD CONSTRAINT "purchase_receipts_number_check"
    CHECK ("number" > 0) NOT VALID;

ALTER TABLE "purchase_receipt_lines"
  ADD CONSTRAINT "purchase_receipt_lines_landed_check"
    CHECK ("landed_cost" >= 0 AND "damaged_qty" >= 0 AND "damaged_value" >= 0) NOT VALID,
  -- A variant always names its catalog item.
  ADD CONSTRAINT "purchase_receipt_lines_variant_check"
    CHECK ("variant_id" IS NULL OR "catalog_item_id" IS NOT NULL) NOT VALID;

ALTER TABLE "purchase_receipts" VALIDATE CONSTRAINT "purchase_receipts_kind_check";
ALTER TABLE "purchase_receipts" VALIDATE CONSTRAINT "purchase_receipts_landed_basis_check";
ALTER TABLE "purchase_receipts" VALIDATE CONSTRAINT "purchase_receipts_landed_value_check";
ALTER TABLE "purchase_receipts" VALIDATE CONSTRAINT "purchase_receipts_number_check";
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_landed_check";
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_variant_check";
