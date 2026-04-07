-- CreateTable
CREATE TABLE "order_items_rel" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(10,2) NOT NULL,
    "total_price" DECIMAL(10,2) NOT NULL,
    "category_id" TEXT,
    "modifiers" JSONB,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_items_rel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_items_rel_order_id_idx" ON "order_items_rel"("order_id");
CREATE INDEX "order_items_rel_restaurant_id_menu_item_id_idx" ON "order_items_rel"("restaurant_id", "menu_item_id");
CREATE INDEX "order_items_rel_restaurant_id_status_idx" ON "order_items_rel"("restaurant_id", "status");

-- AddForeignKey
ALTER TABLE "order_items_rel" ADD CONSTRAINT "order_items_rel_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
