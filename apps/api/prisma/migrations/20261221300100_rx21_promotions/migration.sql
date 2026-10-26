-- RX-21 schemes / promotions engine (retail-erp-plan §6 lane T).
--
-- One table: a scheme belongs to exactly one outlet (business_id) or one
-- brand (franchise_id, written by franchise HQ; applies at every outlet on
-- the brand catalog). The kind's figures and the target (categories, items,
-- variants) are `rule` JSON; the validity window is local time in the
-- business's zone (dates inclusive, days 0 = Sunday, HH:MM times).
-- Order lines need no column: what a scheme took off a line lives on the
-- order line JSON (`orders.items[].promotionId`, `items[].promotions`) and
-- the schemes an order applied on `orders.pricing.promotions`.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). Additive: a new
-- table only. Rollback = DROP TABLE "promotions".
-- Not applied to staging/prod by this PR.

CREATE TABLE "promotions" (
    "id" TEXT NOT NULL,
    "business_id" TEXT,
    "franchise_id" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "rule" JSONB NOT NULL DEFAULT '{}',
    "stackable" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "starts_on" DATE,
    "ends_on" DATE,
    "days" SMALLINT[] NOT NULL DEFAULT ARRAY[]::SMALLINT[],
    "from_time" TEXT,
    "to_time" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMP(3),
    "created_by" TEXT,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promotions_owner_check" CHECK (num_nonnulls("business_id", "franchise_id") = 1),
    CONSTRAINT "promotions_kind_check"
      CHECK ("kind" IN ('percent_off', 'amount_off', 'buy_x_get_y', 'n_for_price', 'bill_tier')),
    CONSTRAINT "promotions_window_check"
      CHECK ("starts_on" IS NULL OR "ends_on" IS NULL OR "ends_on" >= "starts_on")
);

CREATE INDEX "promotions_business_id_idx" ON "promotions"("business_id");
CREATE INDEX "promotions_franchise_id_idx" ON "promotions"("franchise_id");

ALTER TABLE "promotions" ADD CONSTRAINT "promotions_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_franchise_id_fkey"
  FOREIGN KEY ("franchise_id") REFERENCES "franchises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
