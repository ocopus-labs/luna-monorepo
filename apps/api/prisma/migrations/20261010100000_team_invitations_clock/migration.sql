-- Team domain (PRD 11, team-brief §14): invitations, soft member removal and
-- the time clock's integrity.

-- ── BE-TEAM-06/-07: stored invitations, accepted by link ─────────────────
CREATE TABLE IF NOT EXISTS "team_invitations" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "message" TEXT,
    "token_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "invited_by_user_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMP(3),
    "accepted_by_user_id" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_invitations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "team_invitations_token_hash_key" ON "team_invitations"("token_hash");
CREATE INDEX IF NOT EXISTS "team_invitations_restaurant_id_status_idx" ON "team_invitations"("restaurant_id", "status");
CREATE INDEX IF NOT EXISTS "team_invitations_email_idx" ON "team_invitations"("email");
-- One pending invitation per business and email. Prisma can't model a
-- partial index, so it lives here only.
CREATE UNIQUE INDEX IF NOT EXISTS "team_invitations_one_pending_per_email"
    ON "team_invitations"("restaurant_id", "email") WHERE ("status" = 'pending');

ALTER TABLE "team_invitations"
    ADD CONSTRAINT "team_invitations_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "team_invitations"
    ADD CONSTRAINT "team_invitations_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── BE-TEAM-11: removal keeps the membership row ─────────────────────────
ALTER TABLE "business_users" ADD COLUMN IF NOT EXISTS "removed_at" TIMESTAMP(3);

-- ── BE-TEAM-12/-15: clock integrity, auto-close and corrections ──────────
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "closed_reason" TEXT;
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "auto_closed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "edited_by_user_id" TEXT;
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "edited_at" TIMESTAMP(3);
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "edit_reason" TEXT;
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "original_clock_in_at" TIMESTAMP(3);
ALTER TABLE "staff_shifts" ADD COLUMN IF NOT EXISTS "original_clock_out_at" TIMESTAMP(3);

-- Double taps before this index left several open shifts per member. Keep the
-- newest open one and close the rest at their own start (zero minutes), so no
-- phantom hours are invented. Inspect first with:
--   SELECT restaurant_id, user_id, count(*) FROM staff_shifts
--   WHERE status = 'active' GROUP BY 1, 2 HAVING count(*) > 1;
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY restaurant_id, user_id
           ORDER BY clock_in_at DESC, id DESC
         ) AS rn
  FROM "staff_shifts"
  WHERE status = 'active'
)
UPDATE "staff_shifts" s
SET status = 'completed',
    clock_out_at = s.clock_in_at,
    duration_mins = 0,
    closed_reason = 'duplicate',
    updated_at = CURRENT_TIMESTAMP
FROM ranked r
WHERE s.id = r.id AND r.rn > 1;

-- One open clock shift per member (BE-TEAM-12). Prisma can't model a partial
-- index, so it lives here only; a concurrent clock-in hits P2002.
CREATE UNIQUE INDEX IF NOT EXISTS "staff_shifts_one_open_per_member"
    ON "staff_shifts"("restaurant_id", "user_id") WHERE ("status" = 'active');
