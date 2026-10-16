-- OFF-05a (offline-write-brief §7, §18.2a items 1-3): invoice at sync.
-- A sale taken offline is invoiced (numbered, dated) when it syncs, but its
-- time of supply is when the guest paid (CGST s.13(2)(a): the earlier of the
-- invoice date and the payment). "supplied_at" holds that earlier time; it is
-- null whenever the time of supply is the invoice date (every online sale),
-- so tax summaries and sales reports bucket by COALESCE(supplied_at,
-- invoiced_at). Additive: no rows are written.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "supplied_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "orders_restaurant_id_supplied_at_idx" ON "orders"("restaurant_id", "supplied_at");
