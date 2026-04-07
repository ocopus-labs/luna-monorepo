-- AlterTable
ALTER TABLE "customers" ADD COLUMN "phone_index" TEXT;
ALTER TABLE "customers" ADD COLUMN "email_index" TEXT;

-- CreateIndex
CREATE INDEX "customers_restaurant_id_phone_index_idx" ON "customers"("restaurant_id", "phone_index");
CREATE INDEX "customers_restaurant_id_email_index_idx" ON "customers"("restaurant_id", "email_index");
