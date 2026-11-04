-- RX-16 (scope addition 2026-11-04): photos from an item import's image URL
-- column. Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- One NEW, empty table, import_image_tasks: per catalog item and URL list,
-- the background fetch's state (pending / done / failed), the stored photo
-- and the error code. Product data only: URLs, the item's name, the sheet
-- row number. Unique (business_id, item_id, url_hash): the same URLs for the
-- same item are fetched and uploaded once.
--
-- Additive only. Rollback = DROP TABLE import_image_tasks.
-- Not applied to staging/prod by this PR.

BEGIN;

CREATE TABLE "import_image_tasks" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "run_id" TEXT,
    "item_id" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "urls" TEXT[] NOT NULL,
    "url_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error_code" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "image_url" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "import_image_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_image_tasks_status_check"
        CHECK ("status" IN ('pending', 'done', 'failed')),
    CONSTRAINT "import_image_tasks_urls_check"
        CHECK (cardinality("urls") BETWEEN 1 AND 10)
);

CREATE UNIQUE INDEX "import_image_tasks_business_id_item_id_url_hash_key"
    ON "import_image_tasks" ("business_id", "item_id", "url_hash");
CREATE INDEX "import_image_tasks_business_id_run_id_status_idx"
    ON "import_image_tasks" ("business_id", "run_id", "status");

ALTER TABLE "import_image_tasks" ADD CONSTRAINT "import_image_tasks_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "import_image_tasks" ADD CONSTRAINT "import_image_tasks_run_id_fkey"
    FOREIGN KEY ("run_id") REFERENCES "import_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
