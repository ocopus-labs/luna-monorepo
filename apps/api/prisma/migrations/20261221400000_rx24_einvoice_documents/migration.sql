-- RX-24 (retail-erp-plan, approved 2026-10-25): e-invoice by manual bulk
-- upload. Hand-authored (dev DB drift: never `prisma migrate dev`); the
-- table statements are what `prisma7 migrate diff` generates for the new
-- `EinvoiceDocument` model, plus SQL-only CHECKs (Prisma ignores CHECKs, so
-- they need no drift-allowlist entry).
--
-- 1. NEW table `einvoice_documents` (empty): one row per B2B document once
--    it is exported to an IRP bulk file or its IRN is recorded. `payload`,
--    `signed_invoice` and `signed_qr_code` hold field-encrypted text
--    (buyer name, address, GSTIN). The FK to `businesses` takes a SHARE ROW
--    EXCLUSIVE lock on `businesses` only while the empty table is validated.
-- 2. Nothing else changes: `orders.irn` / `irn_generated_at` /
--    `einvoice_status` keep their meaning (the import writes `generated`).
--
-- Additive. Rollback = DROP TABLE "einvoice_documents".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "einvoice_documents" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "seller_gstin" TEXT NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_number" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "order_id" TEXT,
    "status" TEXT NOT NULL,
    "origin" TEXT,
    "irn" TEXT,
    "ack_no" TEXT,
    "ack_date" TIMESTAMP(3),
    "signed_qr_code" TEXT,
    "signed_invoice" TEXT,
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

    CONSTRAINT "einvoice_documents_pkey" PRIMARY KEY ("id"),
    -- Keep in step with @ocopus/domain einvoice-irp.ts.
    CONSTRAINT "einvoice_documents_doc_type_check" CHECK ("doc_type" IN ('INV', 'CRN', 'DBN')),
    CONSTRAINT "einvoice_documents_source_kind_check" CHECK ("source_kind" IN ('order', 'refund', 'debit_note', 'transfer')),
    CONSTRAINT "einvoice_documents_status_check" CHECK ("status" IN ('exported', 'generated', 'failed', 'cancel_requested', 'cancelled')),
    CONSTRAINT "einvoice_documents_origin_check" CHECK ("origin" IS NULL OR "origin" IN ('bulk_import', 'manual', 'gsp')),
    -- A generated (or cancelled) document has its IRN.
    CONSTRAINT "einvoice_documents_irn_check" CHECK ("status" NOT IN ('generated', 'cancel_requested', 'cancelled') OR "irn" IS NOT NULL),
    CONSTRAINT "einvoice_documents_export_count_check" CHECK ("export_count" >= 0)
);

-- CreateIndex
CREATE INDEX "einvoice_documents_business_id_status_idx" ON "einvoice_documents"("business_id", "status");

-- CreateIndex
CREATE INDEX "einvoice_documents_business_id_doc_date_idx" ON "einvoice_documents"("business_id", "doc_date");

-- CreateIndex
CREATE INDEX "einvoice_documents_business_id_order_id_idx" ON "einvoice_documents"("business_id", "order_id");

-- CreateIndex
CREATE INDEX "einvoice_documents_seller_gstin_doc_type_doc_number_idx" ON "einvoice_documents"("seller_gstin", "doc_type", "doc_number");

-- CreateIndex
CREATE UNIQUE INDEX "einvoice_documents_business_id_source_kind_source_id_key" ON "einvoice_documents"("business_id", "source_kind", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "einvoice_documents_business_id_irn_key" ON "einvoice_documents"("business_id", "irn");

-- AddForeignKey
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

