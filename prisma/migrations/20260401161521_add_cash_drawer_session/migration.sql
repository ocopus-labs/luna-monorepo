/*
  Warnings:

  - A unique constraint covering the columns `[userId,providerId]` on the table `account` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "cash_drawer_sessions" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "opened_by_id" TEXT NOT NULL,
    "closed_by_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "opening_amount" DECIMAL(10,2) NOT NULL,
    "expected_amount" DECIMAL(10,2),
    "actual_amount" DECIMAL(10,2),
    "difference" DECIMAL(10,2),
    "denominations" JSONB,
    "cash_in" JSONB[] DEFAULT ARRAY[]::JSONB[],
    "cash_out" JSONB[] DEFAULT ARRAY[]::JSONB[],
    "notes" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cash_drawer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "cash_drawer_sessions_restaurant_id_status_idx" ON "cash_drawer_sessions"("restaurant_id", "status");

-- CreateIndex
CREATE INDEX "cash_drawer_sessions_restaurant_id_opened_at_idx" ON "cash_drawer_sessions"("restaurant_id", "opened_at" DESC);

-- CreateIndex
CREATE INDEX "account_userId_idx" ON "account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "account_userId_providerId_key" ON "account"("userId", "providerId");

-- CreateIndex
CREATE INDEX "expenses_restaurant_id_status_expense_date_idx" ON "expenses"("restaurant_id", "status", "expense_date" DESC);

-- CreateIndex
CREATE INDEX "expenses_restaurant_id_category_id_expense_date_idx" ON "expenses"("restaurant_id", "category_id", "expense_date" DESC);

-- CreateIndex
CREATE INDEX "orders_restaurant_id_deleted_at_created_at_idx" ON "orders"("restaurant_id", "deleted_at", "created_at" DESC);

-- CreateIndex
CREATE INDEX "session_userId_idx" ON "session"("userId");

-- CreateIndex
CREATE INDEX "session_expiresAt_idx" ON "session"("expiresAt");

-- CreateIndex
CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");

-- CreateIndex
CREATE INDEX "verification_expiresAt_idx" ON "verification"("expiresAt");

-- AddForeignKey
ALTER TABLE "cash_drawer_sessions" ADD CONSTRAINT "cash_drawer_sessions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_drawer_sessions" ADD CONSTRAINT "cash_drawer_sessions_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_drawer_sessions" ADD CONSTRAINT "cash_drawer_sessions_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
