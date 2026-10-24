-- ORD-4 (foundations plan §4): line returns with server-computed amounts.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the statements
-- are what `prisma7 migrate diff` generates for the two new models.
--
-- Two NEW tables only, keyed by business_id. Nothing on `orders` changes: no
-- column and no index (the plan's rule that an index on `orders` goes in its
-- own CONCURRENTLY migration does not apply). `sales_returns.order_id` has a
-- foreign key to `orders`; adding it takes a SHARE ROW EXCLUSIVE lock on
-- `orders` only for as long as validating the empty new table takes
-- (milliseconds), so it is safe on a live database.
--
-- Additive and idempotent-safe to apply once; rollback = DROP TABLE
-- "sales_return_lines", "sales_returns" (no other object depends on them).
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "sales_returns" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "settlement" TEXT NOT NULL DEFAULT 'refund',
    "currency" TEXT NOT NULL,
    "taxable_value" DECIMAL(12,2) NOT NULL,
    "tax_value" DECIMAL(12,2) NOT NULL,
    "total_value" DECIMAL(12,2) NOT NULL,
    "refund_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "idempotency_hash" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_return_lines" (
    "id" TEXT NOT NULL,
    "return_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "menu_item_id" TEXT,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "line_quantity" INTEGER NOT NULL,
    "tax_rate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxable_value" DECIMAL(12,2) NOT NULL,
    "tax_value" DECIMAL(12,2) NOT NULL,
    "total_value" DECIMAL(12,2) NOT NULL,
    "restock" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_returns_business_id_order_id_idx" ON "sales_returns"("business_id", "order_id");

-- CreateIndex
CREATE INDEX "sales_returns_business_id_created_at_idx" ON "sales_returns"("business_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "sales_returns_business_id_idempotency_key_key" ON "sales_returns"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "sales_return_lines_return_id_idx" ON "sales_return_lines"("return_id");

-- CreateIndex
CREATE INDEX "sales_return_lines_business_id_order_id_order_line_id_idx" ON "sales_return_lines"("business_id", "order_id", "order_line_id");

-- AddForeignKey
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_return_lines" ADD CONSTRAINT "sales_return_lines_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sales_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_return_lines" ADD CONSTRAINT "sales_return_lines_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
