-- Rename end_customers phone columns to match Better Auth's phoneNumber plugin conventions
ALTER TABLE "end_customers" RENAME COLUMN "phone" TO "phone_number";
ALTER TABLE "end_customers" RENAME COLUMN "phone_verified" TO "phone_number_verified";
ALTER TABLE "end_customers" RENAME COLUMN "phone_verified_at" TO "phone_number_verified_at";

-- Rename the unique index + plain index that reference the column
ALTER INDEX "end_customers_phone_key" RENAME TO "end_customers_phone_number_key";
ALTER INDEX "end_customers_phone_idx" RENAME TO "end_customers_phone_number_idx";
