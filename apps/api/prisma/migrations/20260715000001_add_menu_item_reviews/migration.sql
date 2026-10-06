-- CreateTable
CREATE TABLE "menu_item_reviews" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL,
    "end_customer_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menu_item_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "menu_item_reviews_restaurant_id_menu_item_id_end_customer_id_key" ON "menu_item_reviews"("restaurant_id", "menu_item_id", "end_customer_id");

-- CreateIndex
CREATE INDEX "menu_item_reviews_restaurant_id_menu_item_id_idx" ON "menu_item_reviews"("restaurant_id", "menu_item_id");

-- CreateIndex
CREATE INDEX "menu_item_reviews_end_customer_id_idx" ON "menu_item_reviews"("end_customer_id");

-- AddForeignKey
ALTER TABLE "menu_item_reviews" ADD CONSTRAINT "menu_item_reviews_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_item_reviews" ADD CONSTRAINT "menu_item_reviews_end_customer_id_fkey" FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
