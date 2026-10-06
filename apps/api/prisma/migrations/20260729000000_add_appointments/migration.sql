-- Appointments: a booked interval of a staff member's time.
--
-- Phase 2 of docs/SALON-VERTICAL-SPEC.md. One new table, no changes to
-- existing ones, so this is safe to apply while the app is running.
--
-- Hand-authored per CLAUDE.md: the dev DB has drifted and `prisma migrate dev`
-- would reset it. The DDL below was cross-checked against
-- `prisma migrate diff --from-schema-datasource --to-schema-datamodel`; that
-- diff also proposed renaming
-- `menu_item_reviews_restaurant_id_menu_item_id_end_customer_id_ke`, which is
-- pre-existing drift from an earlier migration and deliberately not carried
-- here.
--
-- TIMESTAMPTZ, not the TIMESTAMP(3) every other DateTime column in this schema
-- uses. The overlap constraint added in the following migration is evaluated
-- by Postgres rather than by application code, and `tstzrange` requires a
-- zone-aware type. Storing UTC by convention in a zone-less column is correct
-- only while every session's TimeZone setting agrees -- not a property worth
-- betting double-bookings on. The timestamps that are merely audit trail
-- (confirmed_at, cancelled_at, ...) stay TIMESTAMP(3) like their neighbours.
--
-- Two windows are stored, not one. `start_at`/`end_at` is the service the
-- customer is told about; `block_start_at`/`block_end_at` adds the catalog's
-- setup and changeover buffers and is what the chair is actually unavailable
-- for. The block is stored rather than derived because an EXCLUDE constraint
-- may only reference immutable expressions, and timestamptz interval
-- arithmetic is merely stable. The CHECK constraints below are what stop the
-- two from drifting apart.

-- CreateTable
CREATE TABLE "appointments" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "appointment_number" TEXT NOT NULL,
    "customer_id" TEXT,
    "staff_id" TEXT,
    "order_id" TEXT,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "end_at" TIMESTAMPTZ(3) NOT NULL,
    "block_start_at" TIMESTAMPTZ(3) NOT NULL,
    "block_end_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "source" TEXT NOT NULL DEFAULT 'pos',
    "services" JSONB NOT NULL,
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "confirmed_at" TIMESTAMP(3),
    "checked_in_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "appointments_appointment_number_key" ON "appointments"("appointment_number");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_order_id_key" ON "appointments"("order_id");

-- CreateIndex
CREATE INDEX "appointments_restaurant_id_block_start_at_idx" ON "appointments"("restaurant_id", "block_start_at");

-- CreateIndex
CREATE INDEX "appointments_restaurant_id_staff_id_block_start_at_idx" ON "appointments"("restaurant_id", "staff_id", "block_start_at");

-- CreateIndex
CREATE INDEX "appointments_restaurant_id_status_idx" ON "appointments"("restaurant_id", "status");

-- CreateIndex
CREATE INDEX "appointments_customer_id_idx" ON "appointments"("customer_id");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "business_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Invariants Prisma cannot express. Same shape as the existing
-- `payments_amount_check` / `orders_fx_pair_check` constraints.

-- A zero-length or reversed booking is not a booking. Half-open intervals
-- everywhere else in this codebase, so end must be strictly after start.
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_service_window_check"
    CHECK ("end_at" > "start_at");

-- The occupied block must contain the service window. Without this the
-- exclusion constraint in the next migration would be protecting a range that
-- has quietly stopped corresponding to the appointment it belongs to.
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_block_contains_service_check"
    CHECK ("block_start_at" <= "start_at" AND "block_end_at" >= "end_at");
