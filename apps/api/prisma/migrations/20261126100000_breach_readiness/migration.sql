-- Compliance PR-6 "Breach log, runbook and audit-log integrity"
-- (tmp-inv compliance-plan §5 PR-6; docs/compliance/incident-runbook.md,
-- docs/compliance/audit-log-integrity.md).
--
-- 1. security_incidents + security_incident_notices: the breach register the
--    super-admin screen keeps (clocks: CERT-In 6 h, DPDP Board 72 h, tenants
--    and users without delay) and one row per tenant-owner notice sent.
-- 2. A per-business hash chain over audit_logs and one chain over
--    platform_audit_logs. Rows are sealed shortly after they commit by
--    audit_chain_seal() (an API cron every minute and this migration's
--    backfill), never on the insert path, so no order or payment transaction
--    waits on a per-business lock. audit_chain_verify() recomputes a chain
--    and names the first row that doesn't match.
-- 3. audit_logs becomes append-only at the database: UPDATE only to seal a
--    row (chain columns, once), DELETE only of sealed rows older than one
--    year (DPDP Rule 8(3) keeps logs a year), never TRUNCATE.
--    `SET LOCAL luna.audit_maintenance = 'on'` lifts the guard for one
--    transaction (test cleanup, restore), and only when the session's login
--    role owns the table (who could disable the trigger anyway). With the
--    role split in docs/compliance/sql/audit-roles.sql the API's login is not
--    the owner, so it can't. Only the sealer (which sets
--    `luna.audit_sealing` for its own transaction) may write chain columns.
-- 4. audit_logs.restaurant_id ON DELETE RESTRICT (was CASCADE): a business
--    can't be hard-deleted while it has audit rows.
--
-- Idempotent: every object is created IF NOT EXISTS / OR REPLACE, the FK is
-- swapped only while it still cascades, and the backfill seals only rows
-- with no hash yet.

-- ── 1. Breach register ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "security_incidents" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "category" TEXT NOT NULL,
    "luna_role" TEXT NOT NULL,
    "personal_data" BOOLEAN NOT NULL DEFAULT true,
    "summary" TEXT,
    "occurred_at" TIMESTAMP(3),
    "detected_at" TIMESTAMP(3) NOT NULL,
    "aware_at" TIMESTAMP(3) NOT NULL,
    "contained_at" TIMESTAMP(3),
    "cert_in_reported_at" TIMESTAMP(3),
    "cert_in_reference" TEXT,
    "board_intimated_at" TIMESTAMP(3),
    "board_report_at" TIMESTAMP(3),
    "tenants_notified_at" TIMESTAMP(3),
    "users_notified_at" TIMESTAMP(3),
    "affected_business_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "affected_user_count" INTEGER,
    "affected_guest_count" INTEGER,
    "data_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "closed_at" TIMESTAMP(3),
    "closure_notes" TEXT,
    "drill" BOOLEAN NOT NULL DEFAULT false,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "security_incidents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "security_incidents_severity_check"
      CHECK ("severity" IN ('sev1', 'sev2', 'sev3', 'sev4')),
    CONSTRAINT "security_incidents_status_check"
      CHECK ("status" IN ('open', 'contained', 'resolved', 'closed')),
    CONSTRAINT "security_incidents_role_check"
      CHECK ("luna_role" IN ('processor', 'fiduciary', 'both', 'none'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "security_incidents_reference_key"
  ON "security_incidents"("reference");
CREATE INDEX IF NOT EXISTS "security_incidents_created_at_idx"
  ON "security_incidents"("created_at" DESC);
CREATE INDEX IF NOT EXISTS "security_incidents_status_created_at_idx"
  ON "security_incidents"("status", "created_at" DESC);

-- One row per owner notice. Who it went to is a user id, never an address.
CREATE TABLE IF NOT EXISTS "security_incident_notices" (
    "id" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'tenant_owner',
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sent_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_incident_notices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "security_incident_notices_status_check"
      CHECK ("status" IN ('sent', 'suppressed', 'failed', 'no_recipient'))
);
CREATE INDEX IF NOT EXISTS "security_incident_notices_incident_id_created_at_idx"
  ON "security_incident_notices"("incident_id", "created_at" DESC);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'security_incident_notices_incident_id_fkey'
  ) THEN
    ALTER TABLE "security_incident_notices"
      ADD CONSTRAINT "security_incident_notices_incident_id_fkey"
      FOREIGN KEY ("incident_id") REFERENCES "security_incidents"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ── 2. Chain columns and heads ──────────────────────────────────────────

ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "chain_seq" BIGINT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "prev_hash" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "hash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_restaurant_id_chain_seq_key"
  ON "audit_logs"("restaurant_id", "chain_seq");
-- The sealer's work queue: rows not sealed yet (a few minutes' worth).
CREATE INDEX IF NOT EXISTS "audit_logs_unsealed_idx"
  ON "audit_logs"("restaurant_id", "created_at", "id")
  WHERE "hash" IS NULL;

ALTER TABLE "platform_audit_logs" ADD COLUMN IF NOT EXISTS "chain_seq" BIGINT;
ALTER TABLE "platform_audit_logs" ADD COLUMN IF NOT EXISTS "prev_hash" TEXT;
ALTER TABLE "platform_audit_logs" ADD COLUMN IF NOT EXISTS "hash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "platform_audit_logs_chain_seq_key"
  ON "platform_audit_logs"("chain_seq");
CREATE INDEX IF NOT EXISTS "platform_audit_logs_unsealed_idx"
  ON "platform_audit_logs"("created_at", "id")
  WHERE "hash" IS NULL;

-- One row per chain: 'business:<restaurant id>' or 'platform'. last_* is the
-- newest sealed row (a deleted tail shows as a mismatch); anchor_* is the
-- newest row the retention purge removed (the chain restarts after it).
CREATE TABLE IF NOT EXISTS "audit_chain_heads" (
    "chain_key" TEXT NOT NULL,
    "last_seq" BIGINT NOT NULL DEFAULT 0,
    "last_hash" TEXT NOT NULL,
    "anchor_seq" BIGINT NOT NULL DEFAULT 0,
    "anchor_hash" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_chain_heads_pkey" PRIMARY KEY ("chain_key")
);

-- ── Canonical row → hash ────────────────────────────────────────────────
-- Each field is length-prefixed ("<chars>:<value>", NULL as "-") so no value
-- can shift a field boundary; jsonb is Postgres's own canonical text (keys
-- sorted); timestamps to the millisecond, as stored. Format version
-- 'luna-audit-v1' is the first field: a change of format is a new version.

CREATE OR REPLACE FUNCTION "audit_chain_field"(v TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN v IS NULL THEN '-' ELSE length(v)::text || ':' || v END
$$;

CREATE OR REPLACE FUNCTION "audit_log_row_hash"(
  p_prev TEXT, p_seq BIGINT, p_id TEXT, p_restaurant TEXT, p_user TEXT,
  p_action TEXT, p_resource TEXT, p_resource_id TEXT, p_details JSONB,
  p_ip TEXT, p_ua TEXT, p_created TIMESTAMP
) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    'luna-audit-v1',
    audit_chain_field(p_prev),
    audit_chain_field(p_seq::text),
    audit_chain_field(p_id),
    audit_chain_field(p_restaurant),
    audit_chain_field(p_user),
    audit_chain_field(p_action),
    audit_chain_field(p_resource),
    audit_chain_field(p_resource_id),
    audit_chain_field(p_details::text),
    audit_chain_field(p_ip),
    audit_chain_field(p_ua),
    audit_chain_field(to_char(p_created, 'YYYY-MM-DD"T"HH24:MI:SS.MS'))
  ), 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION "platform_audit_row_hash"(
  p_prev TEXT, p_seq BIGINT, p_id TEXT, p_actor TEXT, p_action TEXT,
  p_target_type TEXT, p_target_id TEXT, p_restaurant TEXT, p_reason TEXT,
  p_before JSONB, p_after JSONB, p_impersonation TEXT, p_ip TEXT, p_ua TEXT,
  p_created TIMESTAMP
) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    'luna-platform-audit-v1',
    audit_chain_field(p_prev),
    audit_chain_field(p_seq::text),
    audit_chain_field(p_id),
    audit_chain_field(p_actor),
    audit_chain_field(p_action),
    audit_chain_field(p_target_type),
    audit_chain_field(p_target_id),
    audit_chain_field(p_restaurant),
    audit_chain_field(p_reason),
    audit_chain_field(p_before::text),
    audit_chain_field(p_after::text),
    audit_chain_field(p_impersonation),
    audit_chain_field(p_ip),
    audit_chain_field(p_ua),
    audit_chain_field(to_char(p_created, 'YYYY-MM-DD"T"HH24:MI:SS.MS'))
  ), 'UTF8')), 'hex')
$$;

-- ── Sealers ─────────────────────────────────────────────────────────────
-- Seal up to p_limit unsealed rows of one chain, oldest first, under a
-- transaction-scoped advisory lock on that chain (two API instances, or the
-- cron and an admin's verify, never interleave). Rows commit out of
-- created_at order sometimes (created_at is the inserting transaction's
-- start); a late row just gets the next sequence number: the chain order is
-- chain_seq, not created_at. SECURITY DEFINER so the production `app` role
-- needs no UPDATE grant on the audit tables (docs/compliance/sql/audit-roles.sql).

CREATE OR REPLACE FUNCTION "audit_chain_seal"(p_restaurant TEXT, p_limit INTEGER DEFAULT 1000)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_key TEXT := 'business:' || p_restaurant;
  v_seq BIGINT;
  v_hash TEXT;
  v_new TEXT;
  r RECORD;
  n INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:' || v_key, 0));
  PERFORM set_config('luna.audit_sealing', 'on', true);
  SELECT last_seq, last_hash INTO v_seq, v_hash
  FROM audit_chain_heads WHERE chain_key = v_key;
  IF NOT FOUND THEN
    v_seq := 0;
    v_hash := repeat('0', 64);
    INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash, anchor_seq, anchor_hash)
    VALUES (v_key, 0, v_hash, 0, v_hash);
  END IF;
  FOR r IN
    SELECT id, restaurant_id, user_id, action, resource, resource_id, details,
           ip_address, user_agent, created_at
    FROM audit_logs
    WHERE restaurant_id = p_restaurant AND hash IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE
  LOOP
    v_seq := v_seq + 1;
    v_new := audit_log_row_hash(v_hash, v_seq, r.id, r.restaurant_id, r.user_id,
      r.action, r.resource, r.resource_id, r.details, r.ip_address, r.user_agent,
      r.created_at);
    UPDATE audit_logs SET chain_seq = v_seq, prev_hash = v_hash, hash = v_new
    WHERE id = r.id;
    v_hash := v_new;
    n := n + 1;
  END LOOP;
  IF n > 0 THEN
    UPDATE audit_chain_heads
    SET last_seq = v_seq, last_hash = v_hash, updated_at = now()
    WHERE chain_key = v_key;
  END IF;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION "platform_audit_chain_seal"(p_limit INTEGER DEFAULT 1000)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_key TEXT := 'platform';
  v_seq BIGINT;
  v_hash TEXT;
  v_new TEXT;
  r RECORD;
  n INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:' || v_key, 0));
  PERFORM set_config('luna.audit_sealing', 'on', true);
  SELECT last_seq, last_hash INTO v_seq, v_hash
  FROM audit_chain_heads WHERE chain_key = v_key;
  IF NOT FOUND THEN
    v_seq := 0;
    v_hash := repeat('0', 64);
    INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash, anchor_seq, anchor_hash)
    VALUES (v_key, 0, v_hash, 0, v_hash);
  END IF;
  FOR r IN
    SELECT id, actor_user_id, action, target_type, target_id, restaurant_id,
           reason, before, after, impersonation_session_id, ip, user_agent,
           created_at
    FROM platform_audit_logs
    WHERE hash IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE
  LOOP
    v_seq := v_seq + 1;
    v_new := platform_audit_row_hash(v_hash, v_seq, r.id, r.actor_user_id,
      r.action, r.target_type, r.target_id, r.restaurant_id, r.reason,
      r.before, r.after, r.impersonation_session_id, r.ip, r.user_agent,
      r.created_at);
    UPDATE platform_audit_logs SET chain_seq = v_seq, prev_hash = v_hash, hash = v_new
    WHERE id = r.id;
    v_hash := v_new;
    n := n + 1;
  END LOOP;
  IF n > 0 THEN
    UPDATE audit_chain_heads
    SET last_seq = v_seq, last_hash = v_hash, updated_at = now()
    WHERE chain_key = v_key;
  END IF;
  RETURN n;
END $$;

-- ── Verifiers ───────────────────────────────────────────────────────────
-- Walk a chain in chain_seq order from its anchor and return the first row
-- that breaks it, with why:
--   sequence_gap        a row is missing before this one (deleted)
--   prev_hash_mismatch  this row doesn't follow the previous one
--   hash_mismatch       this row's content changed after sealing
--   partial_seal        chain columns half set
--   head_mismatch       the newest sealed rows are missing (tail deleted) or
--                       the head was rewritten (first_broken_id = last row)
-- checked = sealed rows walked; unsealed = rows still waiting for the sealer.

CREATE OR REPLACE FUNCTION "audit_chain_verify"(p_restaurant TEXT)
RETURNS TABLE (checked BIGINT, unsealed BIGINT, last_seq BIGINT, first_broken_id TEXT, broken_reason TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_key TEXT := 'business:' || p_restaurant;
  h RECORD;
  r RECORD;
  v_expect_seq BIGINT := 1;
  v_prev TEXT := repeat('0', 64);
  v_last_seq BIGINT := 0;
  v_last_id TEXT := NULL;
  v_checked BIGINT := 0;
  v_unsealed BIGINT;
  v_has_head BOOLEAN;
BEGIN
  SELECT count(*) INTO v_unsealed FROM audit_logs a
  WHERE a.restaurant_id = p_restaurant AND a.hash IS NULL AND a.chain_seq IS NULL;

  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = v_key;
  v_has_head := FOUND;
  IF v_has_head THEN
    v_expect_seq := h.anchor_seq + 1;
    v_prev := h.anchor_hash;
  END IF;

  FOR r IN
    SELECT a.id, a.restaurant_id, a.user_id, a.action, a.resource, a.resource_id,
           a.details, a.ip_address, a.user_agent, a.created_at, a.chain_seq,
           a.prev_hash, a.hash
    FROM audit_logs a
    WHERE a.restaurant_id = p_restaurant
      AND (a.chain_seq IS NOT NULL OR a.hash IS NOT NULL OR a.prev_hash IS NOT NULL)
    ORDER BY a.chain_seq NULLS FIRST, a.id
  LOOP
    IF r.chain_seq IS NULL OR r.hash IS NULL OR r.prev_hash IS NULL THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'partial_seal'::text;
      RETURN;
    END IF;
    IF r.chain_seq <> v_expect_seq THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'sequence_gap'::text;
      RETURN;
    END IF;
    IF r.prev_hash <> v_prev THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'prev_hash_mismatch'::text;
      RETURN;
    END IF;
    IF r.hash <> audit_log_row_hash(r.prev_hash, r.chain_seq, r.id, r.restaurant_id,
         r.user_id, r.action, r.resource, r.resource_id, r.details, r.ip_address,
         r.user_agent, r.created_at) THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'hash_mismatch'::text;
      RETURN;
    END IF;
    v_checked := v_checked + 1;
    v_prev := r.hash;
    v_last_seq := r.chain_seq;
    v_last_id := r.id;
    v_expect_seq := r.chain_seq + 1;
  END LOOP;

  IF (v_has_head AND (h.last_seq <> v_last_seq OR h.last_hash <> v_prev))
     OR (NOT v_has_head AND v_checked > 0) THEN
    RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, v_last_id, 'head_mismatch'::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, NULL::text, NULL::text;
END $$;

CREATE OR REPLACE FUNCTION "platform_audit_chain_verify"()
RETURNS TABLE (checked BIGINT, unsealed BIGINT, last_seq BIGINT, first_broken_id TEXT, broken_reason TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  h RECORD;
  r RECORD;
  v_expect_seq BIGINT := 1;
  v_prev TEXT := repeat('0', 64);
  v_last_seq BIGINT := 0;
  v_last_id TEXT := NULL;
  v_checked BIGINT := 0;
  v_unsealed BIGINT;
  v_has_head BOOLEAN;
BEGIN
  SELECT count(*) INTO v_unsealed FROM platform_audit_logs p
  WHERE p.hash IS NULL AND p.chain_seq IS NULL;

  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = 'platform';
  v_has_head := FOUND;
  IF v_has_head THEN
    v_expect_seq := h.anchor_seq + 1;
    v_prev := h.anchor_hash;
  END IF;

  FOR r IN
    SELECT p.*
    FROM platform_audit_logs p
    WHERE p.chain_seq IS NOT NULL OR p.hash IS NOT NULL OR p.prev_hash IS NOT NULL
    ORDER BY p.chain_seq NULLS FIRST, p.id
  LOOP
    IF r.chain_seq IS NULL OR r.hash IS NULL OR r.prev_hash IS NULL THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'partial_seal'::text;
      RETURN;
    END IF;
    IF r.chain_seq <> v_expect_seq THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'sequence_gap'::text;
      RETURN;
    END IF;
    IF r.prev_hash <> v_prev THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'prev_hash_mismatch'::text;
      RETURN;
    END IF;
    IF r.hash <> platform_audit_row_hash(r.prev_hash, r.chain_seq, r.id,
         r.actor_user_id, r.action, r.target_type, r.target_id, r.restaurant_id,
         r.reason, r.before, r.after, r.impersonation_session_id, r.ip,
         r.user_agent, r.created_at) THEN
      RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, r.id, 'hash_mismatch'::text;
      RETURN;
    END IF;
    v_checked := v_checked + 1;
    v_prev := r.hash;
    v_last_seq := r.chain_seq;
    v_last_id := r.id;
    v_expect_seq := r.chain_seq + 1;
  END LOOP;

  IF (v_has_head AND (h.last_seq <> v_last_seq OR h.last_hash <> v_prev))
     OR (NOT v_has_head AND v_checked > 0) THEN
    RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, v_last_id, 'head_mismatch'::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_checked, v_unsealed, v_last_seq, NULL::text, NULL::text;
END $$;

-- ── 3. Append-only guards ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION "audit_logs_guard"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_chain TEXT[] := ARRAY['chain_seq', 'prev_hash', 'hash'];
BEGIN
  IF current_setting('luna.audit_maintenance', true) = 'on'
     AND session_user::text = (
       SELECT tableowner FROM pg_tables
       WHERE schemaname = TG_TABLE_SCHEMA AND tablename = TG_TABLE_NAME
     ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Only the sealer sets the chain columns.
    NEW.chain_seq := NULL;
    NEW.prev_hash := NULL;
    NEW.hash := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.hash IS NULL
       AND current_setting('luna.audit_sealing', true) = 'on'
       AND (to_jsonb(NEW) - v_chain) = (to_jsonb(OLD) - v_chain) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'AUDIT_APPEND_ONLY: audit_logs rows cannot be changed (row %)', OLD.id
      USING ERRCODE = 'P0001';
  END IF;

  -- DELETE: only the retention purge, of sealed rows past the one-year term
  -- (DPDP Rules 2025 Rule 8(3)). The newest purged row becomes the anchor the
  -- verifier restarts the chain from.
  IF OLD.hash IS NOT NULL AND OLD.created_at < (now() AT TIME ZONE 'UTC') - INTERVAL '1 year' THEN
    UPDATE audit_chain_heads
    SET anchor_seq = OLD.chain_seq, anchor_hash = OLD.hash, updated_at = now()
    WHERE chain_key = 'business:' || OLD.restaurant_id AND anchor_seq < OLD.chain_seq;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AUDIT_IN_TERM: audit_logs row % is inside its retention term', OLD.id
    USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS "audit_logs_guard_row" ON "audit_logs";
CREATE TRIGGER "audit_logs_guard_row"
  BEFORE INSERT OR UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_guard"();

CREATE OR REPLACE FUNCTION "audit_logs_no_truncate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('luna.audit_maintenance', true) = 'on'
     AND session_user::text = (
       SELECT tableowner FROM pg_tables
       WHERE schemaname = TG_TABLE_SCHEMA AND tablename = TG_TABLE_NAME
     ) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'AUDIT_APPEND_ONLY: audit_logs cannot be truncated' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS "audit_logs_no_truncate" ON "audit_logs";
CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_no_truncate"();

-- platform_audit_logs was already append-only (business_billing). It now
-- also lets the sealer set the chain columns of a row, once, and clears them
-- on insert.
CREATE OR REPLACE FUNCTION "platform_audit_logs_append_only"() RETURNS trigger AS $$
DECLARE
  v_chain TEXT[] := ARRAY['chain_seq', 'prev_hash', 'hash'];
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.hash IS NULL
     AND current_setting('luna.audit_sealing', true) = 'on'
     AND (to_jsonb(NEW) - v_chain) = (to_jsonb(OLD) - v_chain) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'platform_audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "platform_audit_logs_clear_chain"() RETURNS trigger AS $$
BEGIN
  NEW.chain_seq := NULL;
  NEW.prev_hash := NULL;
  NEW.hash := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "platform_audit_logs_clear_chain" ON "platform_audit_logs";
CREATE TRIGGER "platform_audit_logs_clear_chain"
  BEFORE INSERT ON "platform_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "platform_audit_logs_clear_chain"();

-- ── Retention purge ─────────────────────────────────────────────────────
-- The one way to delete audit rows (compliance PR-3 calls it): the longest
-- prefix of a business's chain that is entirely older than p_before, so the
-- chain left behind still starts right after its anchor. The guard still
-- refuses any row inside the one-year term, failing the whole purge.

CREATE OR REPLACE FUNCTION "audit_chain_purge"(p_restaurant TEXT, p_before TIMESTAMP)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_upto BIGINT;
  n INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_chain:business:' || p_restaurant, 0));
  SELECT min(chain_seq) - 1 INTO v_upto FROM audit_logs
  WHERE restaurant_id = p_restaurant AND chain_seq IS NOT NULL AND created_at >= p_before;
  IF v_upto IS NULL THEN
    SELECT max(chain_seq) INTO v_upto FROM audit_logs
    WHERE restaurant_id = p_restaurant AND chain_seq IS NOT NULL;
  END IF;
  IF v_upto IS NULL OR v_upto < 1 THEN
    RETURN 0;
  END IF;
  DELETE FROM audit_logs WHERE restaurant_id = p_restaurant AND chain_seq <= v_upto;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Only the owner (and, with the role split, the roles granted there) may
-- run the definer functions.
REVOKE EXECUTE ON FUNCTION "audit_chain_seal"(TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "platform_audit_chain_seal"(INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "audit_chain_verify"(TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "platform_audit_chain_verify"() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "audit_chain_purge"(TEXT, TIMESTAMP) FROM PUBLIC;

-- ── 4. No cascade from a business to its audit log ─────────────────────

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_restaurant_id_fkey' AND confdeltype <> 'r'
  ) THEN
    ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_restaurant_id_fkey";
    ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ── Backfill: seal every existing row ───────────────────────────────────
-- Batched per business (5,000 rows a call) so no single statement walks a
-- whole large tenant at once; re-running seals only what is still unsealed.

DO $$
DECLARE
  b RECORD;
  n INTEGER;
BEGIN
  FOR b IN SELECT DISTINCT restaurant_id FROM audit_logs WHERE hash IS NULL LOOP
    LOOP
      n := audit_chain_seal(b.restaurant_id, 5000);
      EXIT WHEN n = 0;
    END LOOP;
  END LOOP;
  LOOP
    n := platform_audit_chain_seal(5000);
    EXIT WHEN n = 0;
  END LOOP;
END $$;
