-- RX-48 (retail-erp-plan §6 lane T): store credit wallet and gift vouchers.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statements are what `prisma7 migrate diff` generates for the four new
-- models, plus CHECKs and two partial unique indexes Prisma can't model (both
-- in schema-drift-allowlist.sql).
--
-- 1. Four NEW tables, all keyed by business_id:
--      customer_wallets       one per customer (FK (business_id, customer_id)
--                             → customers, RESTRICT: a customer is erased by
--                             anonymising, never deleted)
--      wallet_entries         the wallet statement
--      gift_vouchers          the code is stored only as a salted SHA-256
--      gift_voucher_entries   each voucher's history
--    Their FKs to `customers` / `businesses` take a SHARE ROW EXCLUSIVE lock
--    on those tables only while the empty new tables are validated
--    (milliseconds).
-- 2. CHECKs: balances never below zero (a voucher never above its face
--    value), entry kinds, methods and statuses from @ocopus/domain
--    stored-value.ts.
-- 3. One spend per payment (wallet) and one redemption per payment
--    (voucher): partial unique indexes; a partial index for the hourly
--    expiry sweep; a same-business FK from a replacement voucher to the one
--    it replaced.
--
-- Nothing on an existing table changes. Existing exchange slips
-- (`sales_returns.credit_balance`) keep working as they are; moving them into
-- wallets is the optional backfill script (tmp-inv/rx48/backfill-slips.cjs).
-- The accounting doc types `wallet_entry` and `gift_voucher` are added to the
-- two CHECKs that mirror ACCOUNTING_DOC_TYPES by 20261221700300_rx48_ledger_doc_types
-- (it must sort after RX-29's, which rewrote those CHECKs).
--
-- Additive; rollback = DROP TABLE "gift_voucher_entries", "gift_vouchers",
-- "wallet_entries", "customer_wallets".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "customer_wallets" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_wallets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_wallets_balance_check" CHECK ("balance" >= 0)
);

-- CreateTable
CREATE TABLE "wallet_entries" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "drawer_session_id" TEXT,
    "payment_id" TEXT,
    "refund_id" TEXT,
    "order_id" TEXT,
    "return_id" TEXT,
    "source_return_id" TEXT,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_entries_pkey" PRIMARY KEY ("id"),
    -- Keep in step with WALLET_ENTRY_KINDS (@ocopus/domain stored-value.ts).
    CONSTRAINT "wallet_entries_kind_check" CHECK ("kind" IN (
        'top_up', 'spend', 'refund', 'return_credit', 'slip_transfer', 'merge_in', 'merge_out')),
    CONSTRAINT "wallet_entries_amount_check" CHECK ("amount" <> 0 AND "balance_after" >= 0),
    -- Money in names how it came (STORED_VALUE_FUNDING_METHODS); nothing else does.
    CONSTRAINT "wallet_entries_method_check" CHECK (
        ("kind" = 'top_up' AND "method" IN ('cash', 'card', 'upi'))
        OR ("kind" <> 'top_up' AND "method" IS NULL)),
    -- Money in is positive, a spend negative.
    CONSTRAINT "wallet_entries_sign_check" CHECK (
        ("kind" IN ('top_up', 'refund', 'return_credit', 'slip_transfer', 'merge_in') AND "amount" > 0)
        OR ("kind" IN ('spend', 'merge_out') AND "amount" < 0))
);

-- CreateTable
CREATE TABLE "gift_vouchers" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "code_hash" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "face_value" DECIMAL(14,2) NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "expires_at" TIMESTAMPTZ(3),
    "method" TEXT,
    "reference" TEXT,
    "drawer_session_id" TEXT,
    "replaced_from_id" TEXT,
    "issued_by" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" TEXT,
    "void_reason" TEXT,
    "void_settlement" TEXT,
    "closed_amount" DECIMAL(14,2),
    "closed_at" TIMESTAMPTZ(3),
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gift_vouchers_pkey" PRIMARY KEY ("id"),
    -- Keep in step with VOUCHER_STATUSES.
    CONSTRAINT "gift_vouchers_status_check" CHECK ("status" IN ('active', 'voided', 'expired', 'replaced')),
    CONSTRAINT "gift_vouchers_balance_check" CHECK (
        "face_value" > 0 AND "balance" >= 0 AND "balance" <= "face_value"),
    -- Sold for money, or a replacement carrying another voucher's balance.
    CONSTRAINT "gift_vouchers_method_check" CHECK (
        ("method" IN ('cash', 'card', 'upi') AND "replaced_from_id" IS NULL)
        OR ("method" IS NULL AND "replaced_from_id" IS NOT NULL)),
    CONSTRAINT "gift_vouchers_void_check" CHECK (
        ("status" = 'voided') = ("void_settlement" IS NOT NULL)
        AND ("void_settlement" IS NULL OR "void_settlement" IN ('cash', 'card', 'upi', 'forfeit'))),
    -- A closed voucher holds nothing.
    CONSTRAINT "gift_vouchers_closed_check" CHECK ("status" = 'active' OR "balance" = 0)
);

-- CreateTable
CREATE TABLE "gift_voucher_entries" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "voucher_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "payment_id" TEXT,
    "refund_id" TEXT,
    "order_id" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gift_voucher_entries_pkey" PRIMARY KEY ("id"),
    -- Keep in step with VOUCHER_ENTRY_KINDS.
    CONSTRAINT "gift_voucher_entries_kind_check" CHECK ("kind" IN (
        'issue', 'redeem', 'refund', 'void', 'expire', 'replace_out', 'replace_in')),
    CONSTRAINT "gift_voucher_entries_amount_check" CHECK ("amount" <> 0 AND "balance_after" >= 0),
    CONSTRAINT "gift_voucher_entries_sign_check" CHECK (
        ("kind" IN ('issue', 'refund', 'replace_in') AND "amount" > 0)
        OR ("kind" IN ('redeem', 'void', 'expire', 'replace_out') AND "amount" < 0))
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_wallets_business_id_customer_id_key" ON "customer_wallets"("business_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_wallets_business_id_id_key" ON "customer_wallets"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_entries_refund_id_key" ON "wallet_entries"("refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_entries_return_id_key" ON "wallet_entries"("return_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_entries_source_return_id_key" ON "wallet_entries"("source_return_id");

-- CreateIndex
CREATE INDEX "wallet_entries_business_id_wallet_id_created_at_idx" ON "wallet_entries"("business_id", "wallet_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "wallet_entries_business_id_customer_id_idx" ON "wallet_entries"("business_id", "customer_id");

-- CreateIndex
CREATE INDEX "wallet_entries_business_id_payment_id_idx" ON "wallet_entries"("business_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_entries_business_id_idempotency_key_key" ON "wallet_entries"("business_id", "idempotency_key");

-- One spend per payment (SQL only: in schema-drift-allowlist.sql).
CREATE UNIQUE INDEX "wallet_entries_one_spend_per_payment" ON "wallet_entries"("payment_id") WHERE "kind" = 'spend';

-- CreateIndex
CREATE UNIQUE INDEX "gift_vouchers_replaced_from_id_key" ON "gift_vouchers"("replaced_from_id");

-- CreateIndex
CREATE INDEX "gift_vouchers_business_id_status_expires_at_idx" ON "gift_vouchers"("business_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "gift_vouchers_business_id_id_key" ON "gift_vouchers"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "gift_vouchers_business_id_number_key" ON "gift_vouchers"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "gift_vouchers_business_id_code_hash_key" ON "gift_vouchers"("business_id", "code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "gift_vouchers_business_id_idempotency_key_key" ON "gift_vouchers"("business_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "gift_voucher_entries_refund_id_key" ON "gift_voucher_entries"("refund_id");

-- CreateIndex
CREATE INDEX "gift_voucher_entries_business_id_voucher_id_created_at_idx" ON "gift_voucher_entries"("business_id", "voucher_id", "created_at");

-- CreateIndex
CREATE INDEX "gift_voucher_entries_business_id_payment_id_idx" ON "gift_voucher_entries"("business_id", "payment_id");

-- One redemption per payment (SQL only: in schema-drift-allowlist.sql).
CREATE UNIQUE INDEX "gift_voucher_entries_one_redeem_per_payment" ON "gift_voucher_entries"("payment_id") WHERE "kind" = 'redeem';

-- The hourly expiry sweep's scan across businesses (SQL only: in
-- schema-drift-allowlist.sql).
CREATE INDEX "gift_vouchers_active_expiry_idx" ON "gift_vouchers"("expires_at") WHERE "status" = 'active' AND "expires_at" IS NOT NULL;

-- A replacement names a voucher of the same business (SQL only: no Prisma
-- relation field; in schema-drift-allowlist.sql).
ALTER TABLE "gift_vouchers" ADD CONSTRAINT "gift_vouchers_replaced_from_fkey" FOREIGN KEY ("business_id", "replaced_from_id") REFERENCES "gift_vouchers"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_wallets" ADD CONSTRAINT "customer_wallets_business_id_customer_id_fkey" FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_entries" ADD CONSTRAINT "wallet_entries_business_id_wallet_id_fkey" FOREIGN KEY ("business_id", "wallet_id") REFERENCES "customer_wallets"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_entries" ADD CONSTRAINT "wallet_entries_business_id_customer_id_fkey" FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_vouchers" ADD CONSTRAINT "gift_vouchers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_voucher_entries" ADD CONSTRAINT "gift_voucher_entries_business_id_voucher_id_fkey" FOREIGN KEY ("business_id", "voucher_id") REFERENCES "gift_vouchers"("business_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_voucher_entries" ADD CONSTRAINT "gift_voucher_entries_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
