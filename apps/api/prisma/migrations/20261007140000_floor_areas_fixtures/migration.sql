-- Floor plan: areas (rooms/floors), fixtures, table rotation and seat layout.
-- The backfill rules in step 4 are mirrored, and unit-tested, by
-- `src/lib/tables/floor-area-backfill.ts` (planFloorAreaBackfill).

-- 1. Areas -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "floor_areas" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "width" INTEGER NOT NULL DEFAULT 1200,
  "height" INTEGER NOT NULL DEFAULT 800,
  "grid_size" INTEGER NOT NULL DEFAULT 20,
  "background_image_url" TEXT,
  "background_opacity" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  "background_scale" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "background_offset_x" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "background_offset_y" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "background_locked" BOOLEAN NOT NULL DEFAULT true,
  "layout_version" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "floor_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "floor_areas_restaurant_id_name_key" ON "floor_areas"("restaurant_id", "name");
CREATE INDEX IF NOT EXISTS "floor_areas_restaurant_id_sort_order_idx" ON "floor_areas"("restaurant_id", "sort_order");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'floor_areas_restaurant_id_fkey') THEN
    ALTER TABLE "floor_areas" ADD CONSTRAINT "floor_areas_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Fixtures ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "floor_fixtures" (
  "id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "area_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "x" INTEGER NOT NULL,
  "y" INTEGER NOT NULL,
  "width" INTEGER NOT NULL,
  "height" INTEGER NOT NULL,
  "rotation" INTEGER NOT NULL DEFAULT 0,
  "label" TEXT,
  "color" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "floor_fixtures_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "floor_fixtures_restaurant_id_area_id_idx" ON "floor_fixtures"("restaurant_id", "area_id");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'floor_fixtures_restaurant_id_fkey') THEN
    ALTER TABLE "floor_fixtures" ADD CONSTRAINT "floor_fixtures_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'floor_fixtures_area_id_fkey') THEN
    ALTER TABLE "floor_fixtures" ADD CONSTRAINT "floor_fixtures_area_id_fkey"
      FOREIGN KEY ("area_id") REFERENCES "floor_areas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Table columns -----------------------------------------------------------
ALTER TABLE "tables" ADD COLUMN IF NOT EXISTS "area_id" TEXT;
ALTER TABLE "tables" ADD COLUMN IF NOT EXISTS "rotation" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tables" ADD COLUMN IF NOT EXISTS "seat_layout" JSONB;
CREATE INDEX IF NOT EXISTS "tables_restaurant_id_area_id_idx" ON "tables"("restaurant_id", "area_id");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tables_area_id_fkey') THEN
    -- SET NULL is only the backstop: the API refuses to delete an area that
    -- still has tables (409 FLOOR_AREA_NOT_EMPTY).
    ALTER TABLE "tables" ADD CONSTRAINT "tables_area_id_fkey"
      FOREIGN KEY ("area_id") REFERENCES "floor_areas"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. Backfill ----------------------------------------------------------------
-- One area per distinct trimmed `position.floor` per business (first 60
-- characters), plus "Main floor" for that business's tables without one.
-- Businesses with no tables get no area (their first table creates
-- "Main floor"). Each area's canvas grows to hold its furthest table plus a
-- 40-unit margin (at least 1200 x 800, at most 10000). Missing dimensions
-- count as 140 x 140. `position.floor` is then dropped: the area replaces it;
-- `position.section` stays as a grouping within the area. Idempotent: only
-- tables with no area are touched.
INSERT INTO "floor_areas" ("id", "restaurant_id", "name", "sort_order", "width", "height", "updated_at")
SELECT
  gen_random_uuid()::text,
  a.restaurant_id,
  a.area_name,
  (ROW_NUMBER() OVER (
    PARTITION BY a.restaurant_id
    ORDER BY (a.area_name <> 'Main floor'), a.area_name
  ) - 1)::int,
  LEAST(10000, GREATEST(1200, CEIL(a.max_x + 40)))::int,
  LEAST(10000, GREATEST(800, CEIL(a.max_y + 40)))::int,
  CURRENT_TIMESTAMP
FROM (
  SELECT m.restaurant_id, m.area_name, MAX(m.x + m.w) AS max_x, MAX(m.y + m.h) AS max_y
  FROM (
    SELECT
      t."restaurant_id" AS restaurant_id,
      COALESCE(NULLIF(LEFT(BTRIM(t."position"->>'floor'), 60), ''), 'Main floor') AS area_name,
      CASE WHEN (t."position"->>'x') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t."position"->>'x')::numeric ELSE 0 END AS x,
      CASE WHEN (t."position"->>'y') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t."position"->>'y')::numeric ELSE 0 END AS y,
      CASE WHEN (t."dimensions"->>'width') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t."dimensions"->>'width')::numeric ELSE 140 END AS w,
      CASE WHEN (t."dimensions"->>'height') ~ '^[0-9]+(\.[0-9]+)?$' THEN (t."dimensions"->>'height')::numeric ELSE 140 END AS h
    FROM "tables" t
    WHERE t."area_id" IS NULL
  ) m
  GROUP BY m.restaurant_id, m.area_name
) a
ON CONFLICT ("restaurant_id", "name") DO NOTHING;

UPDATE "tables" t
SET "area_id" = fa."id",
    "position" = t."position" - 'floor'
FROM "floor_areas" fa
WHERE t."area_id" IS NULL
  AND fa."restaurant_id" = t."restaurant_id"
  AND fa."name" = COALESCE(NULLIF(LEFT(BTRIM(t."position"->>'floor'), 60), ''), 'Main floor');
