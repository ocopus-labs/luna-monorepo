-- Read-only reconciliation report: historical DUPLICATE loyalty earn rows.
--
-- Before migration 20261005100000_loyalty_coupon_idempotency, one completed
-- order could be awarded points two or three times (INF-08 / CUS-11). That
-- migration keys only the OLDEST earn row per order (`earn:<orderId>`); the
-- later duplicates stay in place, unkeyed, for a human to review. This query
-- lists them with the over-award per account. It changes nothing.
--
-- Run:  npx prisma db execute --file prisma/scripts/loyalty-duplicate-earns.sql --schema prisma/schema.prisma
-- (db execute prints no rows; to see output, run it in psql or a SQL client.)
--
-- To correct an account, use the staff "adjust points" endpoint (it is
-- audited) rather than editing balances by hand.

WITH earns AS (
  SELECT
    t.id,
    t.loyalty_account_id,
    t.order_id,
    t.points,
    t.created_at,
    t.idempotency_key,
    ROW_NUMBER() OVER (
      PARTITION BY t.order_id
      ORDER BY t.created_at ASC, t.id ASC
    ) AS rn
  FROM loyalty_transactions t
  WHERE t.type = 'earn' AND t.order_id IS NOT NULL
)
SELECT
  a.restaurant_id,
  e.loyalty_account_id,
  a.customer_id,
  e.order_id,
  e.id            AS duplicate_tx_id,
  e.points        AS duplicate_points,
  e.created_at    AS duplicate_created_at,
  SUM(e.points) OVER (PARTITION BY e.loyalty_account_id) AS account_over_award,
  a.points        AS account_balance_now
FROM earns e
JOIN loyalty_accounts a ON a.id = e.loyalty_account_id
WHERE e.rn > 1
ORDER BY a.restaurant_id, e.loyalty_account_id, e.order_id, e.created_at;
