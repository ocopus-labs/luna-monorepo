-- LAN-01 (offline-write-brief §10, BE-LAN-01): the outlet hub.
--
-- `devices.is_hub` already exists (TAURI-03). This adds who designated the
-- hub and when, the status the hub reports with its heartbeat (clients
-- connected, replica position; no PII), and a partial unique index so a
-- business has at most one live hub (single hub, D17): a second concurrent
-- designation fails on it instead of leaving two.
--
-- `sync_commands.via_device_id`: the hub that relayed a command (the `via`
-- envelope); null when the capturing device sent it itself.
--
-- Additive. Hand-authored (dev DB drift: never `prisma migrate dev`). NOT
-- applied to staging/prod from this branch.

BEGIN;

ALTER TABLE "devices"
  ADD COLUMN IF NOT EXISTS "hub_designated_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hub_designated_by" TEXT,
  ADD COLUMN IF NOT EXISTS "hub_status" JSONB,
  ADD COLUMN IF NOT EXISTS "hub_status_at" TIMESTAMP(3);

-- A revoked device is never the hub.
UPDATE "devices" SET "is_hub" = false WHERE "is_hub" AND "revoked_at" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "devices_one_hub_per_business"
  ON "devices" ("restaurant_id")
  WHERE "is_hub" AND "revoked_at" IS NULL;

ALTER TABLE "sync_commands" ADD COLUMN IF NOT EXISTS "via_device_id" TEXT;

COMMIT;
