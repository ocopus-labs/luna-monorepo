-- Platform admin phase B (platform-admin brief §8, §9): step-up 2FA and the
-- rebuilt impersonation.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- ── Step-up 2FA (D15) ───────────────────────────────────────────────────
-- One row per session: the last time its user re-entered a 2FA code. A
-- sensitive admin action needs `verified_at` within the last 15 minutes. It
-- lives beside Better Auth's `session` table (not on it) so Better Auth never
-- reads or writes it, and it goes with the session.
CREATE TABLE "platform_step_ups" (
    "session_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL,
    CONSTRAINT "platform_step_ups_pkey" PRIMARY KEY ("session_id"),
    CONSTRAINT "platform_step_ups_session_id_fkey" FOREIGN KEY ("session_id")
      REFERENCES "session"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "platform_step_ups_user_id_idx" ON "platform_step_ups"("user_id");

-- ── Impersonation (D16) ─────────────────────────────────────────────────
-- Rows are now kept after a stop (the target's Security page lists them),
-- so an admin session can appear on many rows: the unique index goes, and
-- "one open impersonation per admin" is a partial unique index instead.
--
-- Sessions started before this release were plain sessions with no
-- `impersonatedBy`, invisible to the new guard: they are ended and their
-- sessions revoked.
UPDATE "impersonation_sessions"
   SET "ended_at" = LEAST("expires_at", now()),
       "end_reason" = 'superseded'
 WHERE "ended_at" IS NULL;
DELETE FROM "session"
 WHERE "id" IN (SELECT "imp_session_id" FROM "impersonation_sessions" WHERE "end_reason" = 'superseded');

DROP INDEX IF EXISTS "impersonation_sessions_admin_session_id_key";
CREATE INDEX "impersonation_sessions_admin_session_id_idx" ON "impersonation_sessions"("admin_session_id");
CREATE INDEX "impersonation_sessions_target_user_id_created_at_idx"
  ON "impersonation_sessions"("target_user_id", "created_at" DESC);
CREATE UNIQUE INDEX "impersonation_sessions_one_open_per_admin"
  ON "impersonation_sessions"("admin_user_id") WHERE "ended_at" IS NULL;
ALTER TABLE "impersonation_sessions"
  ADD CONSTRAINT "impersonation_sessions_mode_check" CHECK ("mode" IN ('read', 'write'));

COMMIT;
