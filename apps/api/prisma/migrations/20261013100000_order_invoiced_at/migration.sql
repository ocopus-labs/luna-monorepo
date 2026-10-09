-- Finance phase C (finance-brief BE-FIN-19, BE-FIN-20, D10).
--
-- 1. `orders.invoiced_at`: the GST invoice date is the moment the order became
--    fully paid (when its invoice number is assigned), not when it was opened.
--    GST, the tax export and the accounting exports bucket invoices by it.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "invoiced_at" TIMESTAMP(3);

-- Backfill settled orders from their payments: the latest money-taking
-- payment (completed, or refunded since) is the one that settled the order;
-- its processed time, else its creation. An order with no such payment (a
-- zero-total order, settled at creation) falls back to its own creation.
UPDATE "orders" AS o
SET "invoiced_at" = COALESCE(
        (
            SELECT MAX(COALESCE(p."processed_at", p."created_at"))
            FROM "payments" AS p
            WHERE p."order_id" = o."id"
              AND p."restaurant_id" = o."restaurant_id"
              AND p."deleted_at" IS NULL
              AND p."status" IN ('completed', 'partially_refunded', 'refunded')
        ),
        o."created_at"
    )
WHERE o."payment_status" IN ('paid', 'partially_refunded', 'refunded')
  AND o."invoiced_at" IS NULL;

CREATE INDEX IF NOT EXISTS "orders_restaurant_id_invoiced_at_idx"
    ON "orders" ("restaurant_id", "invoiced_at");

-- 2. Accounting exports download any number of times (BE-FIN-19). The table
--    was created outside the migration history, so create it if a database
--    doesn't have it yet (same shape as the schema), then add the columns.
CREATE TABLE IF NOT EXISTS "accounting_exports" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'generating',
    "file_url" TEXT,
    "record_count" INTEGER,
    "error" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_exports_restaurant_id_fkey" FOREIGN KEY ("restaurant_id")
        REFERENCES "restaurants" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "accounting_exports_restaurant_id_created_at_idx"
    ON "accounting_exports" ("restaurant_id", "created_at" DESC);

ALTER TABLE "accounting_exports" ADD COLUMN IF NOT EXISTS "downloaded_at" TIMESTAMP(3);
ALTER TABLE "accounting_exports" ADD COLUMN IF NOT EXISTS "download_count" INTEGER NOT NULL DEFAULT 0;

-- Exports already downloaded under the old one-download rule count once.
UPDATE "accounting_exports"
SET "download_count" = 1
WHERE "status" = 'downloaded' AND "download_count" = 0;

-- 3. Invoice numbers are unique per business, not across the platform: every
--    business numbers its own series (default prefix INV), so the second
--    business to invoice INV/2026-27/0001 hit the global unique index and its
--    payment failed (reported as a duplicate payment).
DROP INDEX IF EXISTS "orders_invoice_number_key";
CREATE UNIQUE INDEX IF NOT EXISTS "orders_restaurant_id_invoice_number_key"
    ON "orders" ("restaurant_id", "invoice_number");
