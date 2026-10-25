-- Round idempotency (follow-up to #310): `POST …/orders/:id/items` takes a
-- client idempotency key, so a retry after a lost response replays the order
-- instead of adding the round twice. Hand-authored (dev DB drift: never
-- `prisma migrate dev`); the statements are what `prisma7 migrate diff`
-- generates for the new `OrderRound` model.
--
-- One NEW table only, keyed by business_id. Nothing on `orders` changes: no
-- column and no index. `order_rounds.order_id` has a foreign key to `orders`;
-- adding it takes a SHARE ROW EXCLUSIVE lock on `orders` only for as long as
-- validating the empty new table takes (milliseconds), so it is safe on a
-- live database.
--
-- Additive; rollback = DROP TABLE "order_rounds" (nothing depends on it).
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "order_rounds" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "idempotency_hash" TEXT NOT NULL,
    "item_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_rounds_business_id_order_id_idx" ON "order_rounds"("business_id", "order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_rounds_business_id_idempotency_key_key" ON "order_rounds"("business_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "order_rounds" ADD CONSTRAINT "order_rounds_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_rounds" ADD CONSTRAINT "order_rounds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
