-- PR D1 (domains-plan §6): a short, permanent code per table for the printed
-- QR (`<GUEST_ORIGIN>/t/<code>`). 8 Crockford base32 characters (40 random
-- bits, alphabet without I, L, O, U), unique across all businesses. The code
-- never changes: rotating a table's QR token (`qr_token`) leaves it alone, so
-- a printed stand keeps opening its table with whatever token is current.
--
-- Backfill without row writes: the column is added with a volatile default,
-- which Postgres evaluates per existing row while it rewrites the table, so
-- no row trigger (change_log_tables) fires and `updated_at` is untouched.
-- The rare duplicate is then re-rolled, and new rows take
-- `luna_table_short_code()`, which skips codes already in use (the unique
-- index is the final guard).
--
-- Additive only. Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

-- One random code, no uniqueness check (usable while the column is added).
CREATE OR REPLACE FUNCTION luna_short_code_candidate() RETURNS TEXT
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  alphabet CONSTANT TEXT := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  b BYTEA := uuid_send(gen_random_uuid());
  v BIGINT := 0;
  code TEXT := '';
  i INT;
BEGIN
  -- Bytes 0-4 of a v4 UUID are all random: 40 bits = 8 x 5 bits.
  FOR i IN 0..4 LOOP
    v := (v << 8) | get_byte(b, i);
  END LOOP;
  FOR i IN 1..8 LOOP
    code := substr(alphabet, (v & 31)::INT + 1, 1) || code;
    v := v >> 5;
  END LOOP;
  RETURN code;
END $$;

ALTER TABLE "tables"
  ADD COLUMN IF NOT EXISTS "short_code" TEXT NOT NULL DEFAULT luna_short_code_candidate();

-- A code not used by any table yet: the column default from here on.
CREATE OR REPLACE FUNCTION luna_table_short_code() RETURNS TEXT
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  code TEXT;
BEGIN
  LOOP
    code := luna_short_code_candidate();
    EXIT WHEN NOT EXISTS (SELECT 1 FROM "tables" WHERE "short_code" = code);
  END LOOP;
  RETURN code;
END $$;

-- Re-roll the (astronomically rare) duplicates from the backfill.
DO $$
DECLARE
  dup RECORD;
BEGIN
  FOR dup IN
    SELECT "id" FROM (
      SELECT "id", row_number() OVER (PARTITION BY "short_code" ORDER BY "created_at", "id") AS n
      FROM "tables"
    ) ranked
    WHERE n > 1
  LOOP
    UPDATE "tables" SET "short_code" = luna_table_short_code() WHERE "id" = dup."id";
  END LOOP;
END $$;

ALTER TABLE "tables" ALTER COLUMN "short_code" SET DEFAULT luna_table_short_code();

CREATE UNIQUE INDEX IF NOT EXISTS "tables_short_code_key" ON "tables"("short_code");
