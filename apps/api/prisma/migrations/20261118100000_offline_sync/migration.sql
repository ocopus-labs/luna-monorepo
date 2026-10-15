-- OFF-03a (offline-write-brief §3.6, §14 BE-OFF-03/04/04b/08): the offline
-- sync endpoint. Additive only; no rows are backfilled or rewritten.

-- sync_commands: one row per offline command the server finished (applied,
-- replayed as a no-op, or rejected), inserted in the same transaction as the
-- command's effect, so the primary key makes every command apply exactly
-- once. Deferred and retried commands are not stored. No payload is kept.
CREATE TABLE IF NOT EXISTS "sync_commands" (
    "restaurant_id" TEXT NOT NULL,
    "command_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "prev_hash" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "grant_id" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "code" TEXT,
    "order_id" TEXT,
    "cap_bucket" TEXT,
    "cap_amount" DECIMAL(12,2),
    "result" JSONB,
    "captured_at" TIMESTAMP(3) NOT NULL,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sync_commands_pkey" PRIMARY KEY ("restaurant_id", "command_id")
);
CREATE INDEX IF NOT EXISTS "sync_commands_device_id_seq_idx" ON "sync_commands"("device_id", "seq");
CREATE INDEX IF NOT EXISTS "sync_commands_device_id_grant_id_cap_bucket_idx" ON "sync_commands"("device_id", "grant_id", "cap_bucket");
CREATE INDEX IF NOT EXISTS "sync_commands_applied_at_idx" ON "sync_commands"("applied_at");
DO $$ BEGIN
  ALTER TABLE "sync_commands" ADD CONSTRAINT "sync_commands_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "sync_commands" ADD CONSTRAINT "sync_commands_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- device_sync_state: how far each device's signed chain got (highest seq and
-- its hash) and when it was first seen broken (a seq gap, a prevHash that
-- does not match, or a reused seq). Tamper evidence for the manager.
CREATE TABLE IF NOT EXISTS "device_sync_state" (
    "device_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "last_seq" INTEGER NOT NULL,
    "last_hash" TEXT NOT NULL,
    "chain_broken_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "device_sync_state_pkey" PRIMARY KEY ("device_id")
);
CREATE INDEX IF NOT EXISTS "device_sync_state_restaurant_id_idx" ON "device_sync_state"("restaurant_id");
DO $$ BEGIN
  ALTER TABLE "device_sync_state" ADD CONSTRAINT "device_sync_state_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "device_sync_state" ADD CONSTRAINT "device_sync_state_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- sync_command_failures: server failures per command, so a poison command is
-- reported stuck after 3 while the others keep flowing (§3.7).
CREATE TABLE IF NOT EXISTS "sync_command_failures" (
    "restaurant_id" TEXT NOT NULL,
    "command_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "last_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sync_command_failures_pkey" PRIMARY KEY ("restaurant_id", "command_id")
);
CREATE INDEX IF NOT EXISTS "sync_command_failures_last_at_idx" ON "sync_command_failures"("last_at");
DO $$ BEGIN
  ALTER TABLE "sync_command_failures" ADD CONSTRAINT "sync_command_failures_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Orders: offline provenance (set only by the sync path) and the merge
-- pointer (set by every merge, so a round synced later is redirected).
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "client_captured_at" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_device_id" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_ref" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "call_label" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "offline_flags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "merged_into_order_id" TEXT;
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_offline_ref_idx" ON "orders"("restaurant_id", "offline_ref");

-- Payments: the idempotent replay fingerprint (F2) and the capture time.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "idempotency_hash" TEXT;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "client_captured_at" TIMESTAMP(3);

-- Members: when they stopped being active (actor-at-capture check, §4.7).
ALTER TABLE "business_users" ADD COLUMN IF NOT EXISTS "deactivated_at" TIMESTAMP(3);
