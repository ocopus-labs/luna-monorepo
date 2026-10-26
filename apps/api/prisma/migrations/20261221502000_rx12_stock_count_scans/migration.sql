-- RX-12 scan stock audit (retail-erp-plan §6 lane S). Hand-authored (dev DB
-- drift: never `prisma migrate dev`); the statements are what
-- `prisma7 migrate diff` generates for the new StockCountScan model and the
-- StockCountLine.scannedBase column, plus two SQL CHECKs.
--
-- `stock_count_lines.scanned_base`: a constant default, so PostgreSQL adds it
-- without rewriting the table; the CHECK validates rows that are all 0.
-- `stock_count_scans`: a NEW, empty table (one row per scan attempt; the
-- counter's user id only, no name copy). Its FKs cascade from the count and
-- the line, so cancelling or deleting a count takes its scans with it.
--
-- Additive. Rollback = DROP TABLE "stock_count_scans";
-- ALTER TABLE "stock_count_lines" DROP COLUMN "scanned_base".
-- Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "stock_count_lines" ADD COLUMN     "scanned_base" DECIMAL(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_scanned_base_check" CHECK ("scanned_base" >= 0);

-- CreateTable
CREATE TABLE "stock_count_scans" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "count_id" TEXT NOT NULL,
    "line_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "zone" TEXT NOT NULL DEFAULT '',
    "qty" INTEGER NOT NULL,
    "qty_base" DECIMAL(14,3) NOT NULL,
    "code" TEXT,
    "variant_id" TEXT,
    "counted_by_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_count_scans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_scans_qty_check" CHECK ("qty" <> 0 AND "qty_base" <> 0 AND sign("qty") = sign("qty_base")),
    CONSTRAINT "stock_count_scans_zone_check" CHECK (char_length("zone") <= 40)
);

-- CreateIndex
CREATE INDEX "stock_count_scans_business_id_count_id_inventory_item_id_zo_idx" ON "stock_count_scans"("business_id", "count_id", "inventory_item_id", "zone");

-- CreateIndex
CREATE INDEX "stock_count_scans_line_id_idx" ON "stock_count_scans"("line_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_scans_business_id_count_id_idempotency_key_key" ON "stock_count_scans"("business_id", "count_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "stock_count_scans" ADD CONSTRAINT "stock_count_scans_business_id_count_id_fkey" FOREIGN KEY ("business_id", "count_id") REFERENCES "stock_counts"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_scans" ADD CONSTRAINT "stock_count_scans_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "stock_count_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
