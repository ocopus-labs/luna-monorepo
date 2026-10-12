-- Call staff from the table QR (restroiq-gaps-brief §2, WC-01).
--
-- A guest's call (waiter, bill, water) from the table QR page. One live
-- (open/acknowledged) request per type per table, enforced by a partial
-- unique index Prisma can't model; a repeat tap returns the live one.
-- `tables.calls_muted_until` is the per-table mute (MANAGER+, 30 min).
--
-- The two foreign keys are SQL-only (the Prisma models carry no relation
-- fields, so `Restaurant` and `Table` stay untouched); they are listed in
-- prisma/schema-drift-allowlist.sql.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

CREATE TABLE "service_requests" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "table_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "source" TEXT NOT NULL DEFAULT 'qr',
  "device_hash" TEXT,
  "session_id" TEXT,
  "acknowledged_at" TIMESTAMP(3),
  "acknowledged_by_id" TEXT,
  "resolved_at" TIMESTAMP(3),
  "resolved_by_id" TEXT,
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "service_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_requests_type_check"
    CHECK ("type" IN ('waiter', 'bill', 'water')),
  CONSTRAINT "service_requests_status_check"
    CHECK ("status" IN ('open', 'acknowledged', 'resolved', 'cancelled', 'expired'))
);

CREATE INDEX "service_requests_restaurant_id_status_created_at_idx"
  ON "service_requests"("restaurant_id", "status", "created_at" DESC);

CREATE INDEX "service_requests_restaurant_id_table_id_created_at_idx"
  ON "service_requests"("restaurant_id", "table_id", "created_at" DESC);

-- The sweep (every minute, all businesses): live requests by age.
CREATE INDEX "service_requests_status_created_at_idx"
  ON "service_requests"("status", "created_at");

-- One live request per type per table. A concurrent duplicate hits P2002 and
-- the API returns the live row (`deduplicated: true`).
CREATE UNIQUE INDEX "service_requests_one_live_per_type"
  ON "service_requests"("restaurant_id", "table_id", "type")
  WHERE "status" IN ('open', 'acknowledged');

ALTER TABLE "service_requests"
  ADD CONSTRAINT "service_requests_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "service_requests"
  ADD CONSTRAINT "service_requests_table_id_fkey"
  FOREIGN KEY ("table_id") REFERENCES "tables"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tables" ADD COLUMN "calls_muted_until" TIMESTAMP(3);

COMMIT;
