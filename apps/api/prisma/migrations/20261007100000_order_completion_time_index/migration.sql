-- BE-ORD-02: GET /orders?completedFrom&completedTo filters and sorts on the
-- completion time within a tenant.
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_actual_completion_time_idx" ON "orders"("restaurant_id", "actual_completion_time" DESC);
