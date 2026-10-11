-- Admin console lists (admin-tables brief): newest first with an id
-- tie-breaker, so the default sort of every SUPER_ADMIN table is an index
-- scan. Additive only; no data change. On a large production table, build
-- these with CREATE INDEX CONCURRENTLY by hand before deploying.

-- pa04 Users: ORDER BY created_at DESC, id DESC
CREATE INDEX IF NOT EXISTS "users_created_at_id_idx" ON "users"("created_at" DESC, "id" DESC);

-- pa02 Businesses
CREATE INDEX IF NOT EXISTS "restaurants_created_at_id_idx" ON "restaurants"("created_at" DESC, "id" DESC);

-- pa06 Subscriptions
CREATE INDEX IF NOT EXISTS "subscriptions_created_at_id_idx" ON "subscriptions"("created_at" DESC, "id" DESC);

-- pa13 Webhooks: default sort, and the status facet with it
CREATE INDEX IF NOT EXISTS "webhook_events_created_at_id_idx" ON "webhook_events"("created_at" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "webhook_events_status_created_at_idx" ON "webhook_events"("status", "created_at" DESC);

-- pa16 Announcements
CREATE INDEX IF NOT EXISTS "announcements_created_at_id_idx" ON "announcements"("created_at" DESC, "id" DESC);

-- Invoice register: ORDER BY issued_at DESC, id DESC (cursor pages)
CREATE INDEX IF NOT EXISTS "platform_invoices_issued_at_id_idx" ON "platform_invoices"("issued_at" DESC, "id" DESC);
