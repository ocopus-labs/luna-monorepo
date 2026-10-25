-- RX-34 "F2 remainder" (retail-erp-plan §6 lane B; franchise-plan F2, §2, §4).
-- Hand-authored (dev DB drift: never `prisma migrate dev`). The table and
-- index statements are what `prisma7 migrate diff` generates for the new
-- models; the CHECKs, the partial index, the guard trigger and the chain
-- functions are SQL-only.
--
-- 1. LOC-1 backfill, again (idempotent): any franchise member still missing
--    franchise_relation / hq_access / franchise_joined_at gets company /
--    manager / updated_at (a franchisee row missing hq_access gets console).
--    LOC-1 added and backfilled these columns; this only catches rows written
--    in between by a path that didn't set them.
-- 2. franchises.incomplete: the create wizard's server-side draft (RX-35).
-- 3. NEW franchise_invites (empty): join codes (hashed) and HQ member
--    invites. Flows in RX-35/RX-42; retention 90 days after an invite can no
--    longer be accepted; the email is erased with the person.
-- 4. NEW franchise_user_outlets (empty): an area manager's outlets.
-- 5. NEW franchise_audit_logs (empty): one row per franchise mutation,
--    append-only (franchise_audit_logs_guard, the audit_logs_guard rules:
--    UPDATE only to seal a row once, DELETE only of sealed rows past one
--    year, never TRUNCATE; `luna.audit_maintenance` lifts it for the table
--    owner only), with a hash chain per franchise ('franchise:<id>' in
--    audit_chain_heads) sealed after commit by franchise_audit_chain_seal()
--    (the API's every-minute sealer) and walked by
--    franchise_audit_chain_verify().
--
-- Additive; the new FKs lock `franchises`, `franchise_users` and
-- `businesses` (SHARE ROW EXCLUSIVE) only while the empty tables validate.
-- Rollback: DROP the three tables and the four new functions, DROP COLUMN
-- franchises.incomplete, DELETE FROM audit_chain_heads WHERE chain_key LIKE
-- 'franchise:%'. Not applied to staging/prod by this PR.

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ── 1. LOC-1 backfill (idempotent) ─────────────────────────────────────

UPDATE "businesses"
   SET "franchise_relation" = 'company'
 WHERE "franchise_id" IS NOT NULL AND "franchise_relation" IS NULL;
UPDATE "businesses"
   SET "hq_access" = CASE WHEN "franchise_relation" = 'franchisee' THEN 'console' ELSE 'manager' END
 WHERE "franchise_id" IS NOT NULL AND "hq_access" IS NULL;
UPDATE "businesses"
   SET "franchise_joined_at" = "updated_at"
 WHERE "franchise_id" IS NOT NULL AND "franchise_joined_at" IS NULL;

-- ── 2. Draft brand ─────────────────────────────────────────────────────

-- AlterTable
ALTER TABLE "franchises" ADD COLUMN     "incomplete" BOOLEAN NOT NULL DEFAULT false;

-- ── 3-5. Tables ────────────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "franchise_invites" (
    "id" TEXT NOT NULL,
    "franchise_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "code_hash" TEXT,
    "email" TEXT,
    "role" TEXT,
    "relation" TEXT,
    "hq_access" TEXT,
    "business_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "invited_by_user_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "accepted_by_user_id" TEXT,
    "accepted_business_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "franchise_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "franchise_invites_kind_check"
      CHECK ("kind" IN ('outlet', 'member')),
    CONSTRAINT "franchise_invites_status_check"
      CHECK ("status" IN ('pending', 'accepted', 'revoked', 'expired')),
    CONSTRAINT "franchise_invites_role_check"
      CHECK ("role" IS NULL OR "role" IN ('franchise_owner', 'viewer', 'area_manager')),
    CONSTRAINT "franchise_invites_relation_check"
      CHECK ("relation" IS NULL OR "relation" IN ('company', 'franchisee')),
    CONSTRAINT "franchise_invites_hq_access_check"
      CHECK ("hq_access" IS NULL OR "hq_access" IN ('console', 'manager')),
    CONSTRAINT "franchise_invites_outlet_check"
      CHECK ("kind" <> 'outlet' OR "code_hash" IS NOT NULL),
    CONSTRAINT "franchise_invites_member_check"
      CHECK ("kind" <> 'member' OR ("email" IS NOT NULL AND "role" IS NOT NULL)),
    CONSTRAINT "franchise_invites_attempts_check" CHECK ("attempts" >= 0)
);

-- CreateTable
CREATE TABLE "franchise_user_outlets" (
    "id" TEXT NOT NULL,
    "franchise_id" TEXT NOT NULL,
    "franchise_user_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "franchise_user_outlets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "franchise_audit_logs" (
    "id" TEXT NOT NULL,
    "franchise_id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "business_id" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chain_seq" BIGINT,
    "prev_hash" TEXT,
    "hash" TEXT,

    CONSTRAINT "franchise_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "franchise_invites_code_hash_key" ON "franchise_invites"("code_hash");

-- CreateIndex
CREATE INDEX "franchise_invites_franchise_id_status_idx" ON "franchise_invites"("franchise_id", "status");

-- CreateIndex
CREATE INDEX "franchise_invites_email_idx" ON "franchise_invites"("email");

-- CreateIndex
CREATE INDEX "franchise_user_outlets_franchise_id_idx" ON "franchise_user_outlets"("franchise_id");

-- CreateIndex
CREATE INDEX "franchise_user_outlets_business_id_idx" ON "franchise_user_outlets"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "franchise_user_outlets_franchise_user_id_business_id_key" ON "franchise_user_outlets"("franchise_user_id", "business_id");

-- CreateIndex
CREATE INDEX "franchise_audit_logs_franchise_id_created_at_idx" ON "franchise_audit_logs"("franchise_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "franchise_audit_logs_actor_user_id_idx" ON "franchise_audit_logs"("actor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "franchise_audit_logs_franchise_id_chain_seq_key" ON "franchise_audit_logs"("franchise_id", "chain_seq");

-- The sealer's work queue: rows not sealed yet. Prisma has no syntax for a
-- partial index (schema-drift-allowlist.sql).
CREATE INDEX "franchise_audit_logs_unsealed_idx"
  ON "franchise_audit_logs"("franchise_id", "created_at", "id")
  WHERE "hash" IS NULL;

-- AddForeignKey
ALTER TABLE "franchise_invites" ADD CONSTRAINT "franchise_invites_franchise_id_fkey" FOREIGN KEY ("franchise_id") REFERENCES "franchises"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "franchise_user_outlets" ADD CONSTRAINT "franchise_user_outlets_franchise_id_fkey" FOREIGN KEY ("franchise_id") REFERENCES "franchises"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "franchise_user_outlets" ADD CONSTRAINT "franchise_user_outlets_franchise_user_id_fkey" FOREIGN KEY ("franchise_user_id") REFERENCES "franchise_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "franchise_user_outlets" ADD CONSTRAINT "franchise_user_outlets_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Franchise audit chain ──────────────────────────────────────────────
-- Same canonical form as audit_log_row_hash (length-prefixed fields, jsonb
-- canonical text, millisecond timestamps), format 'luna-franchise-audit-v1'.

CREATE OR REPLACE FUNCTION "franchise_audit_row_hash"(
  p_prev TEXT, p_seq BIGINT, p_id TEXT, p_franchise TEXT, p_actor TEXT,
  p_action TEXT, p_target_type TEXT, p_target_id TEXT, p_business TEXT,
  p_details JSONB, p_created TIMESTAMP
) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    'luna-franchise-audit-v1',
    audit_chain_field(p_prev),
    audit_chain_field(p_seq::text),
    audit_chain_field(p_id),
    audit_chain_field(p_franchise),
    audit_chain_field(p_actor),
    audit_chain_field(p_action),
    audit_chain_field(p_target_type),
    audit_chain_field(p_target_id),
    audit_chain_field(p_business),
    audit_chain_field(p_details::text),
    audit_chain_field(to_char(p_created, 'YYYY-MM-DD"T"HH24:MI:SS.MS'))
  ), 'UTF8')), 'hex')
$$;

CREATE OR REPLACE FUNCTION "franchise_audit_chain_seal"(p_franchise TEXT, p_limit INTEGER DEFAULT 1000)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_key TEXT := 'franchise:' || p_franchise;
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
    SELECT id, franchise_id, actor_user_id, action, target_type, target_id,
           business_id, details, created_at
    FROM franchise_audit_logs
    WHERE franchise_id = p_franchise AND hash IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE
  LOOP
    v_seq := v_seq + 1;
    v_new := franchise_audit_row_hash(v_hash, v_seq, r.id, r.franchise_id,
      r.actor_user_id, r.action, r.target_type, r.target_id, r.business_id,
      r.details, r.created_at);
    UPDATE franchise_audit_logs SET chain_seq = v_seq, prev_hash = v_hash, hash = v_new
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

CREATE OR REPLACE FUNCTION "franchise_audit_chain_verify"(p_franchise TEXT)
RETURNS TABLE (checked BIGINT, unsealed BIGINT, last_seq BIGINT, first_broken_id TEXT, broken_reason TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_key TEXT := 'franchise:' || p_franchise;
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
  SELECT count(*) INTO v_unsealed FROM franchise_audit_logs a
  WHERE a.franchise_id = p_franchise AND a.hash IS NULL AND a.chain_seq IS NULL;

  SELECT * INTO h FROM audit_chain_heads WHERE chain_key = v_key;
  v_has_head := FOUND;
  IF v_has_head THEN
    v_expect_seq := h.anchor_seq + 1;
    v_prev := h.anchor_hash;
  END IF;

  FOR r IN
    SELECT a.id, a.franchise_id, a.actor_user_id, a.action, a.target_type,
           a.target_id, a.business_id, a.details, a.created_at, a.chain_seq,
           a.prev_hash, a.hash
    FROM franchise_audit_logs a
    WHERE a.franchise_id = p_franchise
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
    IF r.hash <> franchise_audit_row_hash(r.prev_hash, r.chain_seq, r.id,
         r.franchise_id, r.actor_user_id, r.action, r.target_type, r.target_id,
         r.business_id, r.details, r.created_at) THEN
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

-- ── Append-only guard ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION "franchise_audit_logs_guard"() RETURNS trigger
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
    RAISE EXCEPTION 'AUDIT_APPEND_ONLY: franchise_audit_logs rows cannot be changed (row %)', OLD.id
      USING ERRCODE = 'P0001';
  END IF;

  -- DELETE: only sealed rows past the one-year term (DPDP Rules 2025 Rule
  -- 8(3)); the newest removed row becomes the chain's anchor.
  IF OLD.hash IS NOT NULL AND OLD.created_at < (now() AT TIME ZONE 'UTC') - INTERVAL '1 year' THEN
    UPDATE audit_chain_heads
    SET anchor_seq = OLD.chain_seq, anchor_hash = OLD.hash, updated_at = now()
    WHERE chain_key = 'franchise:' || OLD.franchise_id AND anchor_seq < OLD.chain_seq;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AUDIT_IN_TERM: franchise_audit_logs row % is inside its retention term', OLD.id
    USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS "franchise_audit_logs_guard_row" ON "franchise_audit_logs";
CREATE TRIGGER "franchise_audit_logs_guard_row"
  BEFORE INSERT OR UPDATE OR DELETE ON "franchise_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "franchise_audit_logs_guard"();

-- audit_logs_no_truncate() is table-agnostic (the owner check reads
-- TG_TABLE_NAME), so the franchise table reuses it.
DROP TRIGGER IF EXISTS "franchise_audit_logs_no_truncate" ON "franchise_audit_logs";
CREATE TRIGGER "franchise_audit_logs_no_truncate"
  BEFORE TRUNCATE ON "franchise_audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_no_truncate"();

REVOKE EXECUTE ON FUNCTION "franchise_audit_chain_seal"(TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "franchise_audit_chain_verify"(TEXT) FROM PUBLIC;

COMMIT;
