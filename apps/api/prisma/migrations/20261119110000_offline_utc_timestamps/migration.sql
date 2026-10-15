-- OFF-04 (found by the §12.5 drill): the price book and the tax history were
-- stamped with the database session's local time. Their columns are
-- TIMESTAMP(3) without a time zone, which Prisma reads and writes as UTC, but
-- the raw INSERT into "menu_revisions" and this trigger's INSERT into
-- "tax_settings_history" relied on DEFAULT CURRENT_TIMESTAMP, i.e. local time
-- when the server's TimeZone isn't UTC. Offline replays then compared a
-- shifted publication time with the UTC capture time and refused to honour a
-- captured price (§4.1) or to pick the tax settings in force at capture.
-- The trigger now writes UTC explicitly (the price book writer does too, in
-- src/lib/sync/price-book.ts). The function is otherwise unchanged; no rows
-- are rewritten (rows already written keep their time; they age out in 30
-- days, and until then such a revision is only re-priced, never refused).
CREATE OR REPLACE FUNCTION change_log_settings() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sec TEXT;
  ver JSONB;
  moved BOOLEAN := FALSE;
BEGIN
  IF NEW."settings" IS DISTINCT FROM OLD."settings" THEN
    FOR sec, ver IN
      SELECT key, value FROM jsonb_each(
        CASE WHEN jsonb_typeof(NEW."settings"->'versions') = 'object'
             THEN NEW."settings"->'versions' ELSE '{}'::JSONB END)
    LOOP
      IF ver IS DISTINCT FROM (OLD."settings"->'versions'->sec) THEN
        INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
        VALUES (NEW."id", 'settings', sec, 'upsert',
                CASE WHEN jsonb_typeof(ver) = 'number' THEN round((ver)::TEXT::NUMERIC)::BIGINT ELSE 0 END);
        moved := TRUE;
      END IF;
    END LOOP;
    IF NOT moved THEN
      INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
      VALUES (NEW."id", 'settings', '*', 'upsert', change_log_ms(now()::TIMESTAMP));
    END IF;
  END IF;

  IF change_log_tax_inputs(NEW."settings", NEW."currency", NEW."address", NEW."type")
     IS DISTINCT FROM change_log_tax_inputs(OLD."settings", OLD."currency", OLD."address", OLD."type") THEN
    INSERT INTO "tax_settings_history" ("restaurant_id", "version", "effective_at", "settings")
    VALUES (
      NEW."id",
      CASE WHEN jsonb_typeof(NEW."settings"->'versions'->'tax') = 'number'
           THEN round((NEW."settings"->'versions'->'tax')::TEXT::NUMERIC)::INTEGER ELSE 0 END,
      (now() AT TIME ZONE 'UTC'),
      change_log_tax_inputs(NEW."settings", NEW."currency", NEW."address", NEW."type")
    );
  END IF;
  RETURN NULL;
END $$;
