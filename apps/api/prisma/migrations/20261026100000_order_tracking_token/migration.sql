-- QR/online guest tracking token as a real, uniquely indexed column.
-- Hand-authored (the dev DB has drift; never `migrate dev` / `reset`). Not
-- applied to staging/prod by the PR that adds it; see DEPLOY NOTES below.
--
-- Why: the public track routes (`/public/order/track/:trackingToken` and the
-- guest cancel/pay/feedback actions) looked the order up with
-- `customer_info #> '{trackingToken}' = $1` and no `restaurant_id`. No index
-- serves that, so every guest call scanned every tenant's orders (5-17 s at
-- 265k orders, holding a pool connection the whole time). The lookup is now
-- `WHERE tracking_token = $1` on the unique index below. The JSON copy stays
-- for older readers.
--
-- Every statement is idempotent, so the out-of-band steps in the deploy notes
-- can run first and this file then finds nothing left to do.

-- 1. The column. Nullable, no default: a catalog-only change (brief ACCESS
--    EXCLUSIVE lock, no table rewrite).
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "tracking_token" TEXT;

-- 2. Backfill from `customer_info->>'trackingToken'`, one owner per token.
--
--    Duplicates: a token is a uuidv4, so two independent orders never share
--    one, but `order.service` split copies the source order's `customer_info`
--    (token included) onto the split-off order. The token belongs to the order
--    it was issued to, so per token the column goes to, in order of
--    preference: an order the guest channel created (`customer_qr`/`online`;
--    a split-off order is stamped `pos`), a live one over a deleted one, then
--    the OLDEST (the original; a split copy is always newer), then the id.
--    The others keep the token only in their JSON and are never resolved by
--    it (before this, `ORDER BY id LIMIT 1` picked one of them at random).
--    A token already in the column (a re-run, or an order the new code
--    wrote) is never assigned again, so the unique index can't fail.
WITH candidates AS (
  SELECT
    "id",
    "customer_info"->>'trackingToken' AS token,
    row_number() OVER (
      PARTITION BY "customer_info"->>'trackingToken'
      ORDER BY
        ("order_source" IN ('customer_qr', 'online')) DESC,
        ("deleted_at" IS NULL) DESC,
        "created_at" ASC,
        "id" ASC
    ) AS rn
  FROM "orders"
  WHERE jsonb_typeof("customer_info"->'trackingToken') = 'string'
    AND "customer_info"->>'trackingToken' <> ''
)
UPDATE "orders" o
SET "tracking_token" = c.token
FROM candidates c
WHERE o."id" = c."id"
  AND c.rn = 1
  AND o."tracking_token" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "orders" t WHERE t."tracking_token" = c.token
  );

-- Report (does not fail the deploy) how many orders share a token with
-- another and were left without the column.
DO $$
DECLARE
  shared integer;
BEGIN
  SELECT count(*) INTO shared
  FROM "orders"
  WHERE "tracking_token" IS NULL
    AND jsonb_typeof("customer_info"->'trackingToken') = 'string'
    AND "customer_info"->>'trackingToken' <> '';
  IF shared > 0 THEN
    RAISE NOTICE 'orders.tracking_token: % order(s) carry a token another order owns (split copies); left NULL', shared;
  END IF;
END $$;

-- 3. The unique index (Prisma's name for `@unique` on `Order.trackingToken`).
--    NULLs don't collide, so staff orders are unaffected.
--    Plain CREATE (Prisma runs the file as one transaction, where CONCURRENTLY
--    is refused): it blocks writes to `orders` while it builds. On a big
--    table create it CONCURRENTLY by hand first (deploy notes); then this is
--    a no-op.
CREATE UNIQUE INDEX IF NOT EXISTS "orders_tracking_token_key"
  ON "orders"("tracking_token");

-- ─── DEPLOY NOTES ──────────────────────────────────────────────────────────
-- Small `orders` table (measured: 271k orders / 18.7k with a token, see the
-- PR): just `prisma migrate deploy`. The backfill touches only QR/online
-- orders (row locks, no table lock) and the index builds in about a second.
--
-- Large `orders` table: run these by hand with psql (autocommit) BEFORE
-- `migrate deploy`, so writes are never blocked for the index build and no
-- single transaction rewrites every guest order:
--
--   ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "tracking_token" TEXT;
--
--   -- one read-only pass picks each token's owner (same rules as step 2)
--   CREATE TABLE "_tracking_token_backfill" AS
--   SELECT "id", token FROM (
--     SELECT "id", "customer_info"->>'trackingToken' AS token,
--       row_number() OVER (
--         PARTITION BY "customer_info"->>'trackingToken'
--         ORDER BY ("order_source" IN ('customer_qr','online')) DESC,
--                  ("deleted_at" IS NULL) DESC, "created_at", "id") AS rn
--     FROM "orders"
--     WHERE jsonb_typeof("customer_info"->'trackingToken') = 'string'
--       AND "customer_info"->>'trackingToken' <> '' AND "tracking_token" IS NULL
--   ) r WHERE rn = 1;
--   CREATE INDEX ON "_tracking_token_backfill"("id");
--
--   -- 5k rows per transaction; repeat until it reports UPDATE 0
--   WITH batch AS (
--     DELETE FROM "_tracking_token_backfill"
--     WHERE "id" IN (SELECT "id" FROM "_tracking_token_backfill" LIMIT 5000)
--     RETURNING "id", token
--   )
--   UPDATE "orders" o SET "tracking_token" = b.token
--   FROM batch b WHERE o."id" = b."id" AND o."tracking_token" IS NULL;
--   \watch 1
--
--   DROP TABLE "_tracking_token_backfill";
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "orders_tracking_token_key"
--     ON "orders"("tracking_token");
--   -- (if CONCURRENTLY fails it leaves an INVALID index: DROP INDEX
--   --  CONCURRENTLY "orders_tracking_token_key" and run it again)
--
-- Either way: API instances still on the previous build keep writing the
-- token only into the JSON until they are replaced, and the new lookup won't
-- find those orders. After the rollout completes, re-run step 2 of this file
-- (the `WITH candidates … UPDATE`) once by hand; it is idempotent and only
-- touches orders still missing the column.
