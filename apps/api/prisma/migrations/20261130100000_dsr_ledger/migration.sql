-- Compliance PR-4: DSR completeness and the request ledger.
--
-- 1. `data_subject_requests`: every access, correction, erasure, grievance
--    and nomination request (staff, end-customer accounts, restaurants'
--    guests), its deadline (DPDP 90 days, GDPR 30 days from receipt) and how
--    it closed. No PII beyond the subject id. `restaurant_id` is the
--    restaurant answering as fiduciary for its guests; ON DELETE SET NULL so
--    the ledger outlives an offboarded business (it is the proof).
-- 2. `privacy_request_intakes`: the public request form's sealed contact
--    details and the hashed one-time code that verifies the address (the
--    clock starts then). Cascade-deleted with the request.
-- 3. `data_export_jobs`: the staff export v2 (a ZIP built in the background,
--    stored encrypted until the emailed link expires, then nulled).
--
-- Additive only. Hand-authored (dev DB drift: never `prisma migrate dev`).
-- NOT applied to staging/prod from this branch.

CREATE TABLE IF NOT EXISTS "data_subject_requests" (
  "id" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "subject_kind" TEXT NOT NULL,
  "subject_id" TEXT,
  "restaurant_id" TEXT,
  "kind" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "regime" TEXT NOT NULL DEFAULT 'dpdp',
  "status" TEXT NOT NULL DEFAULT 'open',
  "received_at" TIMESTAMP(3),
  "due_at" TIMESTAMP(3),
  "alert_sent_at" TIMESTAMP(3),
  "handled_by" TEXT,
  "closed_at" TIMESTAMP(3),
  "resolution" TEXT,
  "audit_ref" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_subject_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "data_subject_requests_subject_kind_check"
    CHECK ("subject_kind" IN ('staff', 'end_customer', 'guest', 'unknown')),
  CONSTRAINT "data_subject_requests_kind_check"
    CHECK ("kind" IN ('access', 'correction', 'erasure', 'grievance', 'nomination')),
  CONSTRAINT "data_subject_requests_channel_check"
    CHECK ("channel" IN ('self_service', 'web_form', 'email', 'phone', 'in_person', 'admin')),
  CONSTRAINT "data_subject_requests_regime_check" CHECK ("regime" IN ('dpdp', 'gdpr')),
  CONSTRAINT "data_subject_requests_status_check"
    CHECK ("status" IN ('pending_verification', 'open', 'in_progress', 'completed', 'rejected', 'withdrawn'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "data_subject_requests_reference_key" ON "data_subject_requests"("reference");
CREATE INDEX IF NOT EXISTS "data_subject_requests_created_at_idx" ON "data_subject_requests"("created_at" DESC);
CREATE INDEX IF NOT EXISTS "data_subject_requests_status_due_at_idx" ON "data_subject_requests"("status", "due_at");
CREATE INDEX IF NOT EXISTS "data_subject_requests_restaurant_id_created_at_idx" ON "data_subject_requests"("restaurant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "data_subject_requests_subject_kind_subject_id_idx" ON "data_subject_requests"("subject_kind", "subject_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'data_subject_requests_restaurant_id_fkey') THEN
    ALTER TABLE "data_subject_requests" ADD CONSTRAINT "data_subject_requests_restaurant_id_fkey"
      FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "privacy_request_intakes" (
  "request_id" TEXT NOT NULL,
  "email_enc" TEXT NOT NULL,
  "email_index" TEXT NOT NULL,
  "name_enc" TEXT,
  "message_enc" TEXT,
  "restaurant_hint_enc" TEXT,
  "code_hash" TEXT,
  "code_expires_at" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "verified_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "privacy_request_intakes_pkey" PRIMARY KEY ("request_id")
);

CREATE INDEX IF NOT EXISTS "privacy_request_intakes_email_index_created_at_idx" ON "privacy_request_intakes"("email_index", "created_at" DESC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'privacy_request_intakes_request_id_fkey') THEN
    ALTER TABLE "privacy_request_intakes" ADD CONSTRAINT "privacy_request_intakes_request_id_fkey"
      FOREIGN KEY ("request_id") REFERENCES "data_subject_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "data_export_jobs" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "request_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "token_hash" TEXT,
  "content_enc" TEXT,
  "size_bytes" INTEGER,
  "error" TEXT,
  "expires_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "downloaded_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_export_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "data_export_jobs_status_check"
    CHECK ("status" IN ('queued', 'running', 'ready', 'failed', 'expired'))
);

CREATE INDEX IF NOT EXISTS "data_export_jobs_user_id_created_at_idx" ON "data_export_jobs"("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "data_export_jobs_status_expires_at_idx" ON "data_export_jobs"("status", "expires_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'data_export_jobs_user_id_fkey') THEN
    ALTER TABLE "data_export_jobs" ADD CONSTRAINT "data_export_jobs_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
