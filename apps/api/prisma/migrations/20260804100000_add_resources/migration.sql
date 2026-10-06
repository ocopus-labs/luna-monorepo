-- Resources: the chair, room or machine a booking occupies.
--
-- Phase 4 of docs/SALON-VERTICAL-SPEC.md. One new table plus one nullable
-- column on `appointments`, so this is safe to apply while the app is running.
--
-- Hand-authored per CLAUDE.md: the dev DB has drifted and `prisma migrate dev`
-- would reset it.
--
-- One table for all three kinds, not one per kind. A salon's constraint is
-- "this thing can only be in one place at a time", and that is the same
-- sentence for a styling chair, a treatment room and a laser. `type` groups
-- them in the UI; nothing branches on it.
--
-- `appointments.resource_id` is nullable and stays NULL for every booking taken
-- before a salon tells the system what its rooms are -- which is the state
-- every business is in on day one. The constraint below exempts NULL exactly as
-- the staff one does, so nothing existing changes behaviour.

-- CreateTable
CREATE TABLE "resources" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'chair',
    "status" TEXT NOT NULL DEFAULT 'active',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "resources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "resources_restaurant_id_name_key" ON "resources"("restaurant_id", "name");
CREATE INDEX "resources_restaurant_id_status_idx" ON "resources"("restaurant_id", "status");

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN "resource_id" TEXT;

-- CreateIndex
--
-- Mirrors the staff index. Availability ranges over the *occupied* window, so
-- both lead with the block start rather than the service start.
CREATE INDEX "appointments_restaurant_id_resource_id_block_start_at_idx"
    ON "appointments"("restaurant_id", "resource_id", "block_start_at");

-- AddForeignKey
--
-- SET NULL, like `staff_id`: removing a chair must not delete the history of
-- what was done in it. Note this FK has no tenant component either, so the
-- service validates that a resource belongs to the business -- the same check
-- `assertStaffInTenant` performs, for the same reason.
ALTER TABLE "resources" ADD CONSTRAINT "resources_restaurant_id_fkey"
    FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_resource_id_fkey"
    FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "resources" ADD CONSTRAINT "resources_status_check"
    CHECK ("status" IN ('active', 'inactive'));

-- The second exclusion constraint, and the reason `btree_gist` was installed in
-- 20260729000001. Identical in shape to the staff one, which is the point: a
-- room being double-booked is the same failure as a stylist being
-- double-booked, and an application-level check races the same way.
--
-- Separate constraint rather than a wider one: a booking may legitimately have
-- a staff member and no resource, or a resource and no staff. Combining the two
-- columns into one EXCLUDE would make each exempt the other's NULL and protect
-- neither.
--
-- PRE-APPLY CHECK. `resource_id` is NULL on every existing row because the
-- column is created above, so this cannot fail on existing data here. An
-- environment that has already been backfilling it must run this first:
--
--   SELECT a.restaurant_id, a.resource_id, a.id, b.id
--   FROM appointments a
--   JOIN appointments b
--     ON a.restaurant_id = b.restaurant_id
--    AND a.resource_id = b.resource_id
--    AND a.id < b.id
--    AND tstzrange(a.block_start_at, a.block_end_at)
--     && tstzrange(b.block_start_at, b.block_end_at)
--   WHERE a.resource_id IS NOT NULL
--     AND a.status NOT IN ('cancelled', 'no_show')
--     AND b.status NOT IN ('cancelled', 'no_show');
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_resource_overlap_excl"
    EXCLUDE USING gist (
        "restaurant_id" WITH =,
        "resource_id" WITH =,
        tstzrange("block_start_at", "block_end_at") WITH &&
    ) WHERE ("status" NOT IN ('cancelled', 'no_show') AND "resource_id" IS NOT NULL);
