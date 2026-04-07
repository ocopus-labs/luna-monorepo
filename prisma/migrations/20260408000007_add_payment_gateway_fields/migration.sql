-- AlterTable
ALTER TABLE "payments" ADD COLUMN "gateway_type" TEXT;
ALTER TABLE "payments" ADD COLUMN "gateway_payment_id" TEXT;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN "stripe_customer_id" TEXT;
