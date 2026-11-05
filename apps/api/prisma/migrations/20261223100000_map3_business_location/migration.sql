-- MAP-3 (maps-plan §5): how a business's (and so a franchise or retail
-- outlet's: every outlet is its own `businesses` row) map pin was set.
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- The pin itself stays where it is (`address.coordinates`). Two nullable
-- columns, no default, no backfill: a metadata-only change, no table
-- rewrite. NULL = unknown (a pin set before MAP-3, or no pin at all).
--
--   location_source      search | gps | pin | typed (a person, through the
--                        location field), or geocoded (the re-geocode
--                        script's --apply, Mapbox permanent geocoding).
--   location_accuracy_m  a GPS fix's accuracy in metres; NULL otherwise.
--
-- No Mapbox place id column, on purpose: Search Box and temporary
-- geocoding results are for temporary use only under Mapbox's terms. We
-- keep only the point the person confirmed on the map.
--
-- The CHECKs are added NOT VALID and then validated: on an empty column the
-- validation is a quick scan, and it never holds a write lock while it runs.
--
-- Rollback = ALTER TABLE "businesses" DROP COLUMN "location_accuracy_m",
--            DROP COLUMN "location_source";
-- Not applied to staging/prod by this PR.

ALTER TABLE "businesses"
  ADD COLUMN IF NOT EXISTS "location_source" TEXT,
  ADD COLUMN IF NOT EXISTS "location_accuracy_m" INTEGER;

ALTER TABLE "businesses" DROP CONSTRAINT IF EXISTS "businesses_location_source_check";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_location_source_check"
  CHECK ("location_source" IS NULL
         OR "location_source" IN ('search', 'gps', 'pin', 'typed', 'geocoded')) NOT VALID;
ALTER TABLE "businesses" VALIDATE CONSTRAINT "businesses_location_source_check";

ALTER TABLE "businesses" DROP CONSTRAINT IF EXISTS "businesses_location_accuracy_m_check";
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_location_accuracy_m_check"
  CHECK ("location_accuracy_m" IS NULL
         OR ("location_accuracy_m" BETWEEN 0 AND 100000
             AND "location_source" = 'gps')) NOT VALID;
ALTER TABLE "businesses" VALIDATE CONSTRAINT "businesses_location_accuracy_m_check";
