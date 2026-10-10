-- Platform admin phase C (platform-admin brief §5, §17 C): the daily Dodo
-- reconcile writes what it finds here; nothing auto-fixes money state.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

CREATE TABLE "billing_drifts" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT,
    "restaurant_id" TEXT,
    "dodo_subscription_id" TEXT,
    "field" TEXT NOT NULL,
    "ours" TEXT,
    "theirs" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "resolution" TEXT,
    "resolved_by" TEXT,
    "resolution_reason" TEXT,
    CONSTRAINT "billing_drifts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_drifts_resolution_check"
      CHECK ("resolution" IS NULL OR "resolution" IN ('cleared', 'acknowledged'))
);

CREATE INDEX "billing_drifts_resolved_at_last_seen_at_idx"
  ON "billing_drifts"("resolved_at", "last_seen_at" DESC);
CREATE INDEX "billing_drifts_subscription_id_idx" ON "billing_drifts"("subscription_id");
CREATE INDEX "billing_drifts_restaurant_id_idx" ON "billing_drifts"("restaurant_id");

-- One open finding per subscription and field: a re-run refreshes it.
CREATE UNIQUE INDEX "billing_drifts_one_open"
  ON "billing_drifts"("subscription_id", "field")
  WHERE "resolved_at" IS NULL;

COMMIT;
