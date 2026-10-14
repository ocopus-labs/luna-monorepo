-- BE-NAT-01 (NAT-08, native-apps-brief §7.2): remote manager approval. A till
-- asks; an owner or manager approves or denies from their phone (fresh
-- re-auth, audited); the requesting cashier claims an approved request once,
-- which issues an ordinary single-use `manager_approvals` token. Additive only.
CREATE TABLE IF NOT EXISTS "manager_approval_requests" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "requested_by_user_id" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'discount',
    "discount_type" TEXT NOT NULL,
    "discount_value" DECIMAL(10,2) NOT NULL,
    "order_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "decided_by_user_id" TEXT,
    "decided_by_member_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_via" TEXT,
    "decided_device_id" TEXT,
    "claimed_at" TIMESTAMP(3),
    "approval_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "manager_approval_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "manager_approval_requests_approval_id_key" ON "manager_approval_requests"("approval_id");
CREATE INDEX IF NOT EXISTS "manager_approval_requests_restaurant_id_status_expires_at_idx" ON "manager_approval_requests"("restaurant_id", "status", "expires_at");
CREATE INDEX IF NOT EXISTS "manager_approval_requests_restaurant_id_requested_by_user_id_created_at_idx" ON "manager_approval_requests"("restaurant_id", "requested_by_user_id", "created_at");
DO $$ BEGIN
  ALTER TABLE "manager_approval_requests" ADD CONSTRAINT "manager_approval_requests_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
