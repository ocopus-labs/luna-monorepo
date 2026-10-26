-- RX-47 (retail-ERP plan §6 M2 Lane S): replenishment. Reorder rules grow
-- min/max, a velocity mode and a source (supplier or warehouse).
-- Hand-authored, additive. `auto_reorder_rules` stays one row per outlet and
-- stock item (= per catalog variant per outlet, through its stock link).
--
-- - max_level: order-up-to level in the item's display unit (null = order
--   `reorder_quantity`, as before).
-- - mode: 'fixed' (every existing rule; the default) or 'velocity' (levels
--   from demand over the last velocity_days complete days in the outlet's
--   time zone: min = reorder_point as safety stock + daily × lead_time_days,
--   max = min + daily × cover_days).
-- - source: 'supplier' (every existing rule; the default) or 'warehouse'
--   (source_business_id = a warehouse of the same entity and GSTIN; the
--   suggestion becomes a transfer request there). No FK: the warehouse is
--   another tenant's row, re-checked by the partner rule on every read and
--   draft, so a closed or removed warehouse just shows as unavailable.
--
-- Constant defaults are metadata-only ALTERs on Postgres 11+ (no rewrite).
-- The scheduled auto-reorder (PurchaseOrderService.checkAutoReorder) keeps
-- running only fixed supplier rules, so existing behaviour is unchanged.
--
-- The CHECKs are SQL-only (not in schema.prisma; `prisma migrate diff`
-- ignores CHECKs, so db:check-drift stays clean).
-- Reverse:
--   ALTER TABLE "auto_reorder_rules"
--     DROP CONSTRAINT "auto_reorder_rules_mode_check",
--     DROP CONSTRAINT "auto_reorder_rules_source_check",
--     DROP CONSTRAINT "auto_reorder_rules_levels_check",
--     DROP CONSTRAINT "auto_reorder_rules_velocity_check",
--     DROP COLUMN "max_level", DROP COLUMN "mode", DROP COLUMN "source",
--     DROP COLUMN "source_business_id", DROP COLUMN "velocity_days",
--     DROP COLUMN "lead_time_days", DROP COLUMN "cover_days";

BEGIN;

SET LOCAL lock_timeout = '15s';

ALTER TABLE "auto_reorder_rules"
  ADD COLUMN "max_level" DECIMAL(10,3),
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'fixed',
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'supplier',
  ADD COLUMN "source_business_id" TEXT,
  ADD COLUMN "velocity_days" INTEGER,
  ADD COLUMN "lead_time_days" INTEGER,
  ADD COLUMN "cover_days" INTEGER;

ALTER TABLE "auto_reorder_rules"
  ADD CONSTRAINT "auto_reorder_rules_mode_check"
    CHECK ("mode" IN ('fixed', 'velocity')),
  ADD CONSTRAINT "auto_reorder_rules_source_check"
    CHECK (
      ("source" = 'supplier' AND "source_business_id" IS NULL)
      OR ("source" = 'warehouse' AND "source_business_id" IS NOT NULL
          AND "source_business_id" <> "business_id")
    ),
  ADD CONSTRAINT "auto_reorder_rules_levels_check"
    CHECK (
      "reorder_point" >= 0 AND "reorder_quantity" >= 0
      AND ("max_level" IS NULL OR "max_level" >= "reorder_point")
    ),
  ADD CONSTRAINT "auto_reorder_rules_velocity_check"
    CHECK (
      ("mode" = 'fixed')
      OR ("mode" = 'velocity'
          AND "velocity_days" IN (7, 14, 28, 56, 90)
          AND "lead_time_days" BETWEEN 0 AND 90
          AND "cover_days" BETWEEN 1 AND 120)
    );

COMMIT;
