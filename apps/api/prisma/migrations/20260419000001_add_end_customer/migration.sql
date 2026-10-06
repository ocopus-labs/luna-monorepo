-- CreateTable
CREATE TABLE "end_customers" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT,
    "image" TEXT,
    "phone" TEXT,
    "phone_verified" BOOLEAN NOT NULL DEFAULT false,
    "phone_verified_at" TIMESTAMP(3),
    "marketing_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deletion_requested_at" TIMESTAMP(3),

    CONSTRAINT "end_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "end_customer_sessions" (
    "id" TEXT NOT NULL,
    "end_customer_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "end_customer_accounts" (
    "id" TEXT NOT NULL,
    "end_customer_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "access_token_expires_at" TIMESTAMP(3),
    "refresh_token_expires_at" TIMESTAMP(3),
    "scope" TEXT,
    "id_token" TEXT,
    "password" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "end_customer_verifications" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_verifications_pkey" PRIMARY KEY ("id")
);

-- AlterTable: add end_customer_id FK column to customers
ALTER TABLE "customers" ADD COLUMN "end_customer_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "end_customers_email_key" ON "end_customers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "end_customers_phone_key" ON "end_customers"("phone");

-- CreateIndex
CREATE INDEX "end_customers_phone_idx" ON "end_customers"("phone");

-- CreateIndex
CREATE INDEX "end_customers_email_idx" ON "end_customers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "end_customer_sessions_token_key" ON "end_customer_sessions"("token");

-- CreateIndex
CREATE INDEX "end_customer_sessions_end_customer_id_idx" ON "end_customer_sessions"("end_customer_id");

-- CreateIndex
CREATE INDEX "end_customer_accounts_end_customer_id_idx" ON "end_customer_accounts"("end_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "end_customer_accounts_provider_id_account_id_key" ON "end_customer_accounts"("provider_id", "account_id");

-- CreateIndex
CREATE INDEX "end_customer_verifications_identifier_idx" ON "end_customer_verifications"("identifier");

-- CreateIndex
CREATE INDEX "customers_end_customer_id_idx" ON "customers"("end_customer_id");

-- AddForeignKey
ALTER TABLE "end_customer_sessions" ADD CONSTRAINT "end_customer_sessions_end_customer_id_fkey" FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "end_customer_accounts" ADD CONSTRAINT "end_customer_accounts_end_customer_id_fkey" FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_end_customer_id_fkey" FOREIGN KEY ("end_customer_id") REFERENCES "end_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
