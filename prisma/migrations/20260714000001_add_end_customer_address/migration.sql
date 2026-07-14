-- CreateTable
CREATE TABLE "end_customer_addresses" (
    "id" TEXT NOT NULL,
    "end_customer_id" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'Home',
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "line1" TEXT NOT NULL,
    "line2" TEXT,
    "landmark" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT,
    "pincode" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "end_customer_addresses_end_customer_id_idx" ON "end_customer_addresses"("end_customer_id");

-- AddForeignKey
ALTER TABLE "end_customer_addresses" ADD CONSTRAINT "end_customer_addresses_end_customer_id_fkey" FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
