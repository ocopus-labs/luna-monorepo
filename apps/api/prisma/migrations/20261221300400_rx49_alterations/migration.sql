-- RX-49 (retail-erp-plan §6 M2, lane T): alteration tickets.
-- Hand-authored (dev DB drift: never `prisma migrate dev`); the table
-- statement is what `prisma7 migrate diff` generates for the new model, plus
-- CHECKs, a partial unique index and two SQL-only foreign keys Prisma can't
-- (or, by choice, doesn't) model (all in schema-drift-allowlist.sql).
--
-- 1. One NEW table, keyed by business_id:
--      alteration_tickets   a tailoring ticket on a sale line (order id + the
--                           line's id in orders.items), its work, sealed
--                           measurements/notes, tailor, due date, status, the
--                           optional catalog service line that charges for it
--                           and the ready notice's outcome.
--    FKs: business_id → businesses (CASCADE, as every tenant table) and
--    (business_id, customer_id) → customers (RESTRICT: a customer is erased
--    by anonymising, never deleted). Both take a SHARE ROW EXCLUSIVE lock on
--    the parent only while the empty new table is validated (milliseconds).
-- 2. CHECKs: status and charge mode from @ocopus/domain alterations.ts; a
--    charge names its bill and line; at most one of a tailor member and an
--    outside tailor's name; collected/cancelled stamps match the status.
-- 3. One live ticket per charge line (partial unique index); a create is
--    keyed by the client (`idempotency_key`, unique per business), so a retry
--    returns the first ticket and its one charge bill.
--
-- Nothing on an existing table changes. Additive; rollback =
-- DROP TABLE "alteration_tickets".
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "alteration_tickets" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "ticket_number" INTEGER NOT NULL,
    "order_id" TEXT NOT NULL,
    "order_item_id" TEXT NOT NULL,
    "item_name" TEXT NOT NULL,
    "customer_id" TEXT,
    "work" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT,
    "measurements" TEXT,
    "notes" TEXT,
    "tailor_user_id" TEXT,
    "tailor_name" TEXT,
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'received',
    "charge_mode" TEXT,
    "charge_order_id" TEXT,
    "charge_item_id" TEXT,
    "idempotency_key" TEXT,
    "notify_customer" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "ready_at" TIMESTAMPTZ(3),
    "notified_at" TIMESTAMPTZ(3),
    "notify_result" TEXT,
    "collected_at" TIMESTAMPTZ(3),
    "collected_by" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" TEXT,
    "cancel_reason" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "alteration_tickets_pkey" PRIMARY KEY ("id"),
    -- Keep in step with ALTERATION_STATUSES (@ocopus/domain alterations.ts).
    CONSTRAINT "alteration_tickets_status_check" CHECK ("status" IN (
        'received', 'in_progress', 'ready', 'collected', 'cancelled')),
    -- ALTERATION_CHARGE_MODES; a charge always names its bill and line.
    CONSTRAINT "alteration_tickets_charge_check" CHECK (
        ("charge_mode" IS NULL AND "charge_order_id" IS NULL AND "charge_item_id" IS NULL)
        OR ("charge_mode" IN ('line', 'separate')
            AND "charge_order_id" IS NOT NULL AND "charge_item_id" IS NOT NULL)),
    -- A `line` charge is on the garment's own bill.
    CONSTRAINT "alteration_tickets_line_charge_check" CHECK (
        "charge_mode" IS DISTINCT FROM 'line' OR "charge_order_id" = "order_id"),
    CONSTRAINT "alteration_tickets_tailor_check" CHECK (
        "tailor_user_id" IS NULL OR "tailor_name" IS NULL),
    CONSTRAINT "alteration_tickets_number_check" CHECK ("ticket_number" > 0),
    CONSTRAINT "alteration_tickets_collected_check" CHECK (
        ("status" = 'collected') = ("collected_at" IS NOT NULL)),
    CONSTRAINT "alteration_tickets_cancelled_check" CHECK (
        ("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
    CONSTRAINT "alteration_tickets_locale_check" CHECK (
        "locale" IS NULL OR "locale" IN ('en', 'hi', 'mr'))
);

-- CreateIndex
CREATE UNIQUE INDEX "alteration_tickets_business_id_ticket_number_key" ON "alteration_tickets"("business_id", "ticket_number");

-- CreateIndex
CREATE UNIQUE INDEX "alteration_tickets_business_id_id_key" ON "alteration_tickets"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "alteration_tickets_business_id_idempotency_key_key" ON "alteration_tickets"("business_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "alteration_tickets_business_id_status_due_date_idx" ON "alteration_tickets"("business_id", "status", "due_date");

-- CreateIndex
CREATE INDEX "alteration_tickets_business_id_order_id_idx" ON "alteration_tickets"("business_id", "order_id");

-- CreateIndex
CREATE INDEX "alteration_tickets_business_id_charge_order_id_idx" ON "alteration_tickets"("business_id", "charge_order_id");

-- CreateIndex
CREATE INDEX "alteration_tickets_business_id_customer_id_idx" ON "alteration_tickets"("business_id", "customer_id");

-- CreateIndex
CREATE INDEX "alteration_tickets_business_id_tailor_user_id_idx" ON "alteration_tickets"("business_id", "tailor_user_id");

-- One live ticket per charge line (drift allowlist: Prisma 7 has no partial
-- unique). A cancelled ticket frees its line for a new one.
CREATE UNIQUE INDEX "alteration_tickets_one_per_charge_line"
    ON "alteration_tickets"("business_id", "charge_order_id", "charge_item_id")
    WHERE "charge_item_id" IS NOT NULL AND "status" <> 'cancelled';

-- SQL-only foreign keys (drift allowlist: the model has no relation fields).
ALTER TABLE "alteration_tickets" ADD CONSTRAINT "alteration_tickets_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "alteration_tickets" ADD CONSTRAINT "alteration_tickets_customer_fkey"
    FOREIGN KEY ("business_id", "customer_id") REFERENCES "customers"("business_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
