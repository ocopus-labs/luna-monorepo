-- RX-25 (retail-erp-plan, approved 2026-10-25): e-way bill by manual bulk
-- upload. Hand-authored (dev DB drift: never `prisma migrate dev`); the
-- table statements match what `prisma7 migrate diff` generates for the new
-- `EwayBillDocument` model, plus SQL-only CHECKs (Prisma ignores CHECKs, so
-- they need no drift-allowlist entry).
--
-- 1. NEW table `eway_bill_documents` (empty): one row per document that
--    moves goods once its transport details are saved, it is exported to
--    an e-way bill bulk file, or its number is recorded. `transport` and
--    `payload` hold field-encrypted text (buyer name and address, vehicle,
--    transporter). The FK to `businesses` takes a SHARE ROW EXCLUSIVE lock
--    on `businesses` only while the empty table is validated.
-- 2. Nothing else changes: `orders.eway_bill_number` keeps its meaning (the
--    import writes the portal's number there, for printing).
--
-- Additive. Rollback = DROP TABLE "eway_bill_documents".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "eway_bill_documents" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "seller_gstin" TEXT NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_number" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "order_id" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'ewb_portal',
    "status" TEXT NOT NULL,
    "origin" TEXT,
    "ewb_no" TEXT,
    "ewb_date" TIMESTAMP(3),
    "valid_until" TIMESTAMP(3),
    "distance_km" INTEGER,
    "transport" TEXT,
    "part_b_pending" BOOLEAN NOT NULL DEFAULT false,
    "part_b_reason" TEXT,
    "part_b_exported_at" TIMESTAMP(3),
    "part_b_updated_at" TIMESTAMP(3),
    "payload" TEXT,
    "payload_total" DECIMAL(14,2),
    "export_count" INTEGER NOT NULL DEFAULT 0,
    "exported_at" TIMESTAMP(3),
    "imported_at" TIMESTAMP(3),
    "last_error" TEXT,
    "cancel_reason" TEXT,
    "cancel_remark" TEXT,
    "cancel_requested_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eway_bill_documents_pkey" PRIMARY KEY ("id"),
    -- Keep in step with @ocopus/domain eway-bill.ts.
    CONSTRAINT "eway_bill_documents_doc_type_check" CHECK ("doc_type" IN ('INV', 'BIL', 'CHL', 'OTH')),
    CONSTRAINT "eway_bill_documents_source_kind_check" CHECK ("source_kind" IN ('order', 'transfer')),
    CONSTRAINT "eway_bill_documents_channel_check" CHECK ("channel" IN ('ewb_portal', 'irp')),
    CONSTRAINT "eway_bill_documents_status_check" CHECK ("status" IN ('draft', 'exported', 'generated', 'failed', 'cancel_requested', 'cancelled')),
    CONSTRAINT "eway_bill_documents_origin_check" CHECK ("origin" IS NULL OR "origin" IN ('bulk_import', 'irp_import', 'manual', 'gsp')),
    -- A generated (or cancelled) bill has its 12-digit number.
    CONSTRAINT "eway_bill_documents_ewb_no_check" CHECK ("status" NOT IN ('generated', 'cancel_requested', 'cancelled') OR "ewb_no" IS NOT NULL),
    CONSTRAINT "eway_bill_documents_ewb_no_format_check" CHECK ("ewb_no" IS NULL OR "ewb_no" ~ '^[0-9]{12}$'),
    CONSTRAINT "eway_bill_documents_distance_check" CHECK ("distance_km" IS NULL OR ("distance_km" >= 0 AND "distance_km" <= 4000)),
    CONSTRAINT "eway_bill_documents_part_b_reason_check" CHECK ("part_b_reason" IS NULL OR "part_b_reason" IN ('1', '2', '3', '4')),
    CONSTRAINT "eway_bill_documents_export_count_check" CHECK ("export_count" >= 0)
);

-- CreateIndex
CREATE INDEX "eway_bill_documents_business_id_status_idx" ON "eway_bill_documents"("business_id", "status");

-- CreateIndex
CREATE INDEX "eway_bill_documents_business_id_doc_date_idx" ON "eway_bill_documents"("business_id", "doc_date");

-- CreateIndex
CREATE INDEX "eway_bill_documents_business_id_order_id_idx" ON "eway_bill_documents"("business_id", "order_id");

-- CreateIndex
CREATE INDEX "eway_bill_documents_seller_gstin_doc_type_doc_number_idx" ON "eway_bill_documents"("seller_gstin", "doc_type", "doc_number");

-- CreateIndex
CREATE UNIQUE INDEX "eway_bill_documents_business_id_source_kind_source_id_key" ON "eway_bill_documents"("business_id", "source_kind", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "eway_bill_documents_business_id_ewb_no_key" ON "eway_bill_documents"("business_id", "ewb_no");

-- AddForeignKey
ALTER TABLE "eway_bill_documents" ADD CONSTRAINT "eway_bill_documents_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
