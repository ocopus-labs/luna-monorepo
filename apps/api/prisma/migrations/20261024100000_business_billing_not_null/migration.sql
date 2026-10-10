-- Platform admin phase B (platform-admin brief §3.2 step 3, §13):
-- subscriptions.restaurant_id becomes NOT NULL now that every subscription
-- belongs to a business.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.
--
-- 1. Account-era Free rows that phase A already closed (`expired`/`canceled`
--    /`failed`, source `free`, no Dodo id, nothing pointing at them) carry no
--    billing information and no business: they are deleted.
-- 2. Anything else with no business is the "Needs a business" queue (a paid
--    or live row): the migration refuses to run until support has resolved
--    it (cancel at period end, then delete or attach), so it can never
--    silently drop a row Dodo still bills.
-- 3. The column becomes NOT NULL.

BEGIN;

DELETE FROM "subscriptions" s
 WHERE s."restaurant_id" IS NULL
   AND s."status" IN ('expired', 'canceled', 'failed')
   AND s."source" = 'free'
   AND s."dodo_subscription_id" IS NULL
   AND NOT EXISTS (SELECT 1 FROM "subscription_payments" p WHERE p."subscription_id" = s."id")
   AND NOT EXISTS (SELECT 1 FROM "subscription_mrr_events" m WHERE m."subscription_id" = s."id");

DO $$
DECLARE
  remaining integer;
BEGIN
  SELECT count(*) INTO remaining FROM "subscriptions" WHERE "restaurant_id" IS NULL;
  IF remaining > 0 THEN
    RAISE EXCEPTION
      'subscriptions has % row(s) with no business (the "Needs a business" queue, admin pa06). Resolve them before applying 20261024100000_business_billing_not_null.',
      remaining;
  END IF;
END $$;

ALTER TABLE "subscriptions" ALTER COLUMN "restaurant_id" SET NOT NULL;

COMMIT;
