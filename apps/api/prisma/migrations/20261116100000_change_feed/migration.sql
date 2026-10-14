-- OFF-02a (offline-write-brief §4.1, §5, BE-OFF-02, BE-OFF-07): the POS change
-- feed and the menu price book. Additive only; no rows are backfilled.
--
-- change_log: one narrow row per changed order, table, floor area, dish stock
-- state, settings section, membership or menu revision, written in the SAME
-- transaction as the change. Row entities are recorded by the AFTER triggers
-- below, so no writer can skip them (orders alone have ~25 writers in a dozen
-- files: payments, settlement, QR, rejection, e-invoice, …). The menu revision
-- is recorded by `recordChange(tx, …)` in the menu writers, next to its price
-- book row. No payload is stored: the feed reads the current state when it is
-- read, through the same projections as the other reads.
--
-- `xid` is the writing transaction's id. The feed orders by (xid, id) and only
-- returns rows of transactions older than the reader's snapshot xmin, so a
-- transaction that took a lower id but commits later is never skipped.
--
-- No foreign key to restaurants on purpose: deleting a business cascades into
-- its orders and tables, whose triggers insert here while the business row is
-- already gone. Rows are pruned after 7 days (CHANGE_LOG_RETENTION_DAYS).
CREATE TABLE IF NOT EXISTS "change_log" (
    "id" BIGSERIAL NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "xid" xid8 NOT NULL DEFAULT pg_current_xact_id(),
    "entity" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "version" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "change_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "change_log_restaurant_id_xid_id_idx" ON "change_log"("restaurant_id", "xid", "id");

-- The newest (xid, id) the retention job has deleted. A cursor below it may
-- have missed rows: the feed answers 410 CHANGES_CURSOR_EXPIRED. One row.
CREATE TABLE IF NOT EXISTS "change_log_watermark" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "xid" xid8 NOT NULL,
    "row_id" BIGINT NOT NULL,
    "pruned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "change_log_watermark_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "change_log_watermark_single_row" CHECK ("id" = 1)
);

-- The menu price book (BE-OFF-07): per catalog revision, the fields the order
-- pricing reads (item and option prices, names, availability, tax codes),
-- written in the transaction that bumps menu_items.revision. Kept 30 days; the
-- current revision of a business is always kept.
CREATE TABLE IF NOT EXISTS "menu_revisions" (
    "restaurant_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pricing" JSONB NOT NULL,
    CONSTRAINT "menu_revisions_pkey" PRIMARY KEY ("restaurant_id", "revision")
);
DO $$ BEGIN
  ALTER TABLE "menu_revisions" ADD CONSTRAINT "menu_revisions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Tax inputs in force over time (brief §4.1): a row whenever anything order
-- tax reads from the business changes (change_log_tax_inputs below: the tax
-- section minus registration number and legal name, taxRate, serviceCharge,
-- currency, address country, business type), written by the restaurants
-- trigger so every writer is covered. "In force at t" = the newest row with effective_at <= t.
-- `version` is settings.versions.tax at the time (informational).
CREATE TABLE IF NOT EXISTS "tax_settings_history" (
    "id" BIGSERIAL NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settings" JSONB NOT NULL,
    CONSTRAINT "tax_settings_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "tax_settings_history_restaurant_id_effective_at_idx" ON "tax_settings_history"("restaurant_id", "effective_at");
DO $$ BEGIN
  ALTER TABLE "tax_settings_history" ADD CONSTRAINT "tax_settings_history_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Triggers ─────────────────────────────────────────────────────────────

-- Epoch milliseconds of a Prisma timestamp (stored as UTC, without zone).
CREATE OR REPLACE FUNCTION change_log_ms(ts TIMESTAMP) RETURNS BIGINT
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE((EXTRACT(EPOCH FROM ts) * 1000)::BIGINT, 0)
$$;

-- orders, tables: entity id = row id, version = updated_at.
CREATE OR REPLACE FUNCTION change_log_row_by_id() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."restaurant_id", TG_ARGV[0], OLD."id", 'delete', change_log_ms(OLD."updated_at"));
  ELSE
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."restaurant_id", TG_ARGV[0], NEW."id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "change_log_orders" ON "orders";
CREATE TRIGGER "change_log_orders" AFTER INSERT OR UPDATE OR DELETE ON "orders"
  FOR EACH ROW EXECUTE FUNCTION change_log_row_by_id('order');

DROP TRIGGER IF EXISTS "change_log_tables" ON "tables";
CREATE TRIGGER "change_log_tables" AFTER INSERT OR UPDATE OR DELETE ON "tables"
  FOR EACH ROW EXECUTE FUNCTION change_log_row_by_id('table');

-- floor_areas: version = layout_version (what sync-state.floor carries).
CREATE OR REPLACE FUNCTION change_log_floor_area() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."restaurant_id", 'floor', OLD."id", 'delete', OLD."layout_version");
  ELSE
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."restaurant_id", 'floor', NEW."id", 'upsert', NEW."layout_version");
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "change_log_floor_areas" ON "floor_areas";
CREATE TRIGGER "change_log_floor_areas" AFTER INSERT OR UPDATE OR DELETE ON "floor_areas"
  FOR EACH ROW EXECUTE FUNCTION change_log_floor_area();

-- catalog_stock_state: entity id = "<menuItemId>:<optionId>" (option '' = the dish).
CREATE OR REPLACE FUNCTION change_log_stock_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."restaurant_id", 'stock', OLD."menu_item_id" || ':' || OLD."option_id", 'delete', change_log_ms(OLD."updated_at"));
  ELSE
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."restaurant_id", 'stock', NEW."menu_item_id" || ':' || NEW."option_id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "change_log_catalog_stock_state" ON "catalog_stock_state";
CREATE TRIGGER "change_log_catalog_stock_state" AFTER INSERT OR UPDATE OR DELETE ON "catalog_stock_state"
  FOR EACH ROW EXECUTE FUNCTION change_log_stock_state();

-- business_users: entity id = the user id; only access-relevant changes
-- (role, status, permissions), not commission edits.
CREATE OR REPLACE FUNCTION change_log_member() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (OLD."restaurant_id", 'member', OLD."user_id", 'delete', change_log_ms(now()::TIMESTAMP));
  ELSE
    INSERT INTO "change_log" ("restaurant_id", "entity", "entity_id", "op", "version")
    VALUES (NEW."restaurant_id", 'member', NEW."user_id", 'upsert', change_log_ms(NEW."updated_at"));
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "change_log_business_users_ins_del" ON "business_users";
CREATE TRIGGER "change_log_business_users_ins_del" AFTER INSERT OR DELETE ON "business_users"
  FOR EACH ROW EXECUTE FUNCTION change_log_member();
DROP TRIGGER IF EXISTS "change_log_business_users_upd" ON "business_users";
CREATE TRIGGER "change_log_business_users_upd" AFTER UPDATE ON "business_users"
  FOR EACH ROW
  WHEN (OLD."role" IS DISTINCT FROM NEW."role"
     OR OLD."status" IS DISTINCT FROM NEW."status"
     OR OLD."permissions" IS DISTINCT FROM NEW."permissions"
     OR OLD."user_id" IS DISTINCT FROM NEW."user_id")
  EXECUTE FUNCTION change_log_member();

-- Everything order tax reads from the business row (resolveTaxSettings,
-- businessPricingSettings, the place-of-supply rule): the tax section without
-- the registration number and legal name (business identity, and a sole
-- proprietor's GSTIN carries their PAN), the flat `taxRate` and
-- `serviceCharge`, the currency (column, and the settings fallback), the
-- address country and the business type. A malformed tax section reads as {}
-- rather than failing the write.
-- (A one-argument draft of this function existed on local DBs only.)
DROP FUNCTION IF EXISTS change_log_tax_inputs(JSONB);
CREATE OR REPLACE FUNCTION change_log_tax_inputs(settings JSONB, currency TEXT, address JSONB, btype TEXT)
RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'tax', CASE WHEN jsonb_typeof(settings->'tax') = 'object'
                THEN (settings->'tax') - 'registrationNumber' - 'legalName'
                ELSE '{}'::JSONB END,
    'taxRate', settings->'taxRate',
    'serviceCharge', settings->'serviceCharge',
    'settingsCurrency', settings->'currency',
    'currency', currency,
    'country', address->'country',
    'type', btype
  )
$$;

-- restaurants: one 'settings' row per section whose settings.versions number
-- moved (entity id = section, version = the new number), or one '*' row when
-- the blob changed without a version bump. Plus the tax history row.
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
    INSERT INTO "tax_settings_history" ("restaurant_id", "version", "settings")
    VALUES (
      NEW."id",
      CASE WHEN jsonb_typeof(NEW."settings"->'versions'->'tax') = 'number'
           THEN round((NEW."settings"->'versions'->'tax')::TEXT::NUMERIC)::INTEGER ELSE 0 END,
      change_log_tax_inputs(NEW."settings", NEW."currency", NEW."address", NEW."type")
    );
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "change_log_restaurants_settings" ON "restaurants";
CREATE TRIGGER "change_log_restaurants_settings" AFTER UPDATE ON "restaurants"
  FOR EACH ROW
  WHEN (OLD."settings" IS DISTINCT FROM NEW."settings"
     OR OLD."currency" IS DISTINCT FROM NEW."currency"
     OR OLD."type" IS DISTINCT FROM NEW."type"
     OR (OLD."address"->'country') IS DISTINCT FROM (NEW."address"->'country'))
  EXECUTE FUNCTION change_log_settings();
