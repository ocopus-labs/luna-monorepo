-- CreateTable
CREATE TABLE "staff_favorites" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "staff_favorites_user_id_restaurant_id_idx" ON "staff_favorites"("user_id", "restaurant_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_favorites_user_id_restaurant_id_menu_item_id_key" ON "staff_favorites"("user_id", "restaurant_id", "menu_item_id");

-- AddForeignKey
ALTER TABLE "staff_favorites" ADD CONSTRAINT "staff_favorites_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
