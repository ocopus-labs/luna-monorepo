-- Double-booking prevention, in the database.
--
-- Phase 2 of docs/SALON-VERTICAL-SPEC.md. Split from
-- 20260729000000_add_appointments deliberately, for two reasons:
--
--   1. It is the first `CREATE EXTENSION` this repository has ever run. If the
--      target database role lacks the privilege, this migration fails and the
--      previous one -- the table itself -- has already succeeded, so the
--      feature degrades to application-level checking rather than the deploy
--      dying with no appointments table at all. btree_gist is a *trusted*
--      extension in PG13+, so a database owner suffices without superuser, but
--      several managed hosts still restrict it. See the note at the end.
--   2. This repo has no down-migrations; corrections ship as new forward
--      migrations. The exclusion predicate is the part most likely to need
--      revising (any future status that should also free a slot means dropping
--      and re-adding it), so it lives where it can be replaced alone.
--
-- An application-level "is this slot free?" check cannot be correct here. Two
-- devices booking the same stylist at the same moment both read no conflict
-- and both insert. The service still pre-checks, but only to return a friendly
-- message -- this constraint is what makes it true.
--
-- PRE-APPLY CHECK. This database has no appointments yet, so the constraint
-- cannot fail on existing data. Any environment where rows already exist must
-- run this first and resolve what it returns, or the ALTER aborts partway:
--
--   SELECT a.restaurant_id, a.staff_id, a.id, b.id
--   FROM appointments a
--   JOIN appointments b
--     ON a.restaurant_id = b.restaurant_id
--    AND a.staff_id = b.staff_id
--    AND a.id < b.id
--    AND tstzrange(a.block_start_at, a.block_end_at)
--     && tstzrange(b.block_start_at, b.block_end_at)
--   WHERE a.staff_id IS NOT NULL
--     AND a.status NOT IN ('cancelled', 'no_show')
--     AND b.status NOT IN ('cancelled', 'no_show');

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- `restaurant_id` and `staff_id` are compared for equality and `block_*` as a
-- range, in one index. GiST cannot do equality on a scalar type by itself --
-- that is precisely what btree_gist adds.
--
-- `tstzrange(a, b)` defaults to `[)` bounds, which is what makes back-to-back
-- bookings legal: 10:00-11:00 and 11:00-12:00 share only the instant 11:00,
-- which the half-open ranges exclude. `[]` bounds here would reject every
-- consecutive appointment in the system.
--
-- The predicate frees a slot only for `cancelled` and `no_show`. A `completed`
-- appointment still consumed that chair, so an overlap with one is a data
-- error rather than history. Rows with no assigned staff are exempt: they are
-- bookings taken before anyone was allocated, and they collide with nothing
-- until they are.
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_staff_overlap_excl"
    EXCLUDE USING gist (
        "restaurant_id" WITH =,
        "staff_id" WITH =,
        tstzrange("block_start_at", "block_end_at") WITH &&
    ) WHERE ("status" NOT IN ('cancelled', 'no_show') AND "staff_id" IS NOT NULL);

-- Deploy note: `entrypoint.sh` runs `prisma migrate deploy` with 30 retries and
-- then `exit 1`, so a role without CREATE privilege for extensions turns this
-- into a container that never boots rather than a degraded feature. Confirm
-- against the target before deploying, or install btree_gist out of band first
-- -- `CREATE EXTENSION IF NOT EXISTS` then succeeds as a no-op.
