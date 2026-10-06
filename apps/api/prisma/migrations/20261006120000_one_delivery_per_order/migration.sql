-- BE-14 / BE-DLV-01: one delivery per order.
--
-- Until now `POST /delivery/assign` inserted a new row on every call, so an
-- order assigned twice has two rows. Keep the most advanced row per order
-- (delivered > in_transit > picked_up > assigned > pending > failed, then the
-- most recently updated) and delete the rest, then enforce uniqueness.
-- Run `SELECT order_id, count(*) FROM deliveries GROUP BY 1 HAVING count(*) > 1`
-- before deploying to see what this removes.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY order_id
           ORDER BY CASE status
                      WHEN 'delivered' THEN 6
                      WHEN 'in_transit' THEN 5
                      WHEN 'picked_up' THEN 4
                      WHEN 'assigned' THEN 3
                      WHEN 'pending' THEN 2
                      ELSE 1
                    END DESC,
                    updated_at DESC,
                    created_at DESC
         ) AS rn
  FROM "deliveries"
)
DELETE FROM "deliveries" d USING ranked r WHERE d.id = r.id AND r.rn > 1;

DROP INDEX IF EXISTS "deliveries_order_id_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "deliveries_order_id_key" ON "deliveries"("order_id");
