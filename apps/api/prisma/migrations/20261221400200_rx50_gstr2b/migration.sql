-- RX-50 (retail-erp-plan §6 M2 row 50, lane D): GSTR-2B JSON import and
-- ITC reconciliation. Hand-authored (dev DB drift: never `prisma migrate
-- dev`); the table statements match what `prisma7 migrate diff` generates
-- for the new `Gstr2bImport` / `Gstr2bRow` models, plus SQL-only CHECKs
-- (Prisma ignores CHECKs, so they need no drift-allowlist entry).
--
-- 1. NEW table `gstr2b_imports` (empty): one GSTR-2B statement per outlet,
--    GSTIN and month (a re-import replaces it).
-- 2. NEW table `gstr2b_rows` (empty): the statement's documents as the
--    suppliers reported them (supplier GSTIN and trade name: business data,
--    no person data). Composite FK to its import, so a row can never sit
--    under another business's import.
-- The FK to `businesses` takes a SHARE ROW EXCLUSIVE lock on `businesses`
-- only while the empty table is validated.
--
-- Additive. Rollback = DROP TABLE "gstr2b_rows"; DROP TABLE "gstr2b_imports".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "gstr2b_imports" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "gstin" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "version" TEXT,
    "generated_on" DATE,
    "file_count" INTEGER NOT NULL DEFAULT 1,
    "file_hash" TEXT NOT NULL,
    "row_count" INTEGER NOT NULL,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "imported_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gstr2b_imports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gstr2b_imports_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "gstr2b_imports_gstin_check" CHECK ("gstin" ~ '^[0-9]{2}[A-Z0-9]{13}$'),
    CONSTRAINT "gstr2b_imports_counts_check" CHECK ("row_count" >= 0 AND "skipped_count" >= 0 AND "file_count" >= 1)
);

-- CreateTable
CREATE TABLE "gstr2b_rows" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "import_id" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "rejected" BOOLEAN NOT NULL DEFAULT false,
    "supplier_gstin" TEXT,
    "supplier_name" TEXT,
    "supplier_period" TEXT,
    "supplier_filed_on" DATE,
    "doc_type" TEXT NOT NULL,
    "invoice_type" TEXT,
    "doc_number" TEXT NOT NULL,
    "doc_key" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "original_doc_number" TEXT,
    "original_doc_key" TEXT,
    "original_doc_date" DATE,
    "place_of_supply" TEXT,
    "reverse_charge" BOOLEAN NOT NULL DEFAULT false,
    "document_value" DECIMAL(14,2),
    "taxable_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cess" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "itc_available" BOOLEAN NOT NULL,
    "itc_reason" TEXT,
    "port_code" TEXT,

    CONSTRAINT "gstr2b_rows_pkey" PRIMARY KEY ("id"),
    -- Keep in step with @ocopus/domain gstr2b.ts.
    CONSTRAINT "gstr2b_rows_section_check" CHECK ("section" IN ('b2b', 'b2ba', 'cdnr', 'cdnra', 'ecom', 'ecoma', 'isd', 'isda', 'impg', 'impgsez')),
    CONSTRAINT "gstr2b_rows_doc_type_check" CHECK ("doc_type" IN ('INV', 'CN', 'DN', 'ISDI', 'ISDC', 'BOE')),
    CONSTRAINT "gstr2b_rows_itc_reason_check" CHECK ("itc_reason" IS NULL OR "itc_reason" IN ('place_of_supply', 'time_limit', 'ims_rejected', 'other'))
);

-- CreateIndex
CREATE INDEX "gstr2b_imports_gstin_period_idx" ON "gstr2b_imports"("gstin", "period");

-- CreateIndex
CREATE UNIQUE INDEX "gstr2b_imports_business_id_id_key" ON "gstr2b_imports"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "gstr2b_imports_business_id_gstin_period_key" ON "gstr2b_imports"("business_id", "gstin", "period");

-- CreateIndex
CREATE INDEX "gstr2b_rows_business_id_import_id_idx" ON "gstr2b_rows"("business_id", "import_id");

-- CreateIndex
CREATE INDEX "gstr2b_rows_business_id_supplier_gstin_doc_key_idx" ON "gstr2b_rows"("business_id", "supplier_gstin", "doc_key");

-- AddForeignKey
ALTER TABLE "gstr2b_imports" ADD CONSTRAINT "gstr2b_imports_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gstr2b_rows" ADD CONSTRAINT "gstr2b_rows_business_id_import_id_fkey" FOREIGN KEY ("business_id", "import_id") REFERENCES "gstr2b_imports"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
