-- RX-16 (retail-erp-plan §6 lane C): bulk spreadsheet import.
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- Two NEW, empty tables. Neither holds a file, a cell or an error row:
--   import_runs               one import applied in batches (sha-256 of the file,
--                             the mapping, counts, where the next batch starts)
--   import_mapping_templates  saved column mappings per business and kind
--
-- Additive only. Rollback = DROP TABLE import_mapping_templates, import_runs.
-- Not applied to staging/prod by this PR.

BEGIN;

CREATE TABLE "import_runs" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "file_hash" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',
    "total_rows" INTEGER NOT NULL,
    "next_row" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'paused',
    "claimed_until" TIMESTAMPTZ(3),
    "counts" JSONB NOT NULL DEFAULT '{}',
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    CONSTRAINT "import_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_runs_entity_check"
        CHECK ("entity" IN ('items', 'stock', 'suppliers', 'customers')),
    CONSTRAINT "import_runs_status_check"
        CHECK ("status" IN ('applying', 'paused', 'done')),
    CONSTRAINT "import_runs_rows_check"
        CHECK ("total_rows" >= 0 AND "next_row" >= 0 AND "next_row" <= "total_rows")
);

CREATE INDEX "import_runs_business_id_created_at_idx"
    ON "import_runs" ("business_id", "created_at" DESC);
CREATE INDEX "import_runs_business_id_entity_file_hash_idx"
    ON "import_runs" ("business_id", "entity", "file_hash");

ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "import_mapping_templates" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "import_mapping_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_mapping_templates_entity_check"
        CHECK ("entity" IN ('items', 'stock', 'suppliers', 'customers'))
);

CREATE UNIQUE INDEX "import_mapping_templates_business_id_entity_name_key"
    ON "import_mapping_templates" ("business_id", "entity", "name");

ALTER TABLE "import_mapping_templates" ADD CONSTRAINT "import_mapping_templates_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
