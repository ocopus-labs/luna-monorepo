-- F-6: two fixes the migration-drift check found. Both are no-ops on a
-- database that is already right, so this is safe on any of them.
--
-- 1. purchase_order_transfers.transfer_id → stock_transfers(id): rx51
--    (20261221207000) declares it, but rx09 (20261221501000) creates
--    stock_transfers later in the history, so on a fresh database (staging,
--    prod, CI) rx51 failed and `prisma migrate deploy` stopped there. rx51
--    now adds it only when the table exists; this adds it once rx09 has run.
--    The dev databases applied the lanes out of order and already have it.
--
-- 2. webhook_events_event_id_key: the old global UNIQUE on event_id, which
--    billing_razorpay (20261104100000) replaced with UNIQUE (provider,
--    event_id) (BE-RZP-07) and drops IF EXISTS. A database where that drop
--    didn't take still refuses a Razorpay event whose id another provider
--    used. The schema has no such index. Dropping it removes a constraint,
--    never data; the composite unique index stays and covers lookups by
--    (provider, event_id).
--
-- Rollback: (1) nothing on a database that had it; elsewhere
-- `ALTER TABLE "purchase_order_transfers" DROP CONSTRAINT
-- "purchase_order_transfers_transfer_id_fkey"`. (2) not wanted (the index is
-- wrong); recreate with `CREATE UNIQUE INDEX "webhook_events_event_id_key" ON
-- "webhook_events"("event_id")` only if every event_id is distinct.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchase_order_transfers_transfer_id_fkey'
      AND conrelid = 'public.purchase_order_transfers'::regclass
  ) THEN
    ALTER TABLE "purchase_order_transfers" ADD CONSTRAINT "purchase_order_transfers_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "stock_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DROP INDEX IF EXISTS "webhook_events_event_id_key";
