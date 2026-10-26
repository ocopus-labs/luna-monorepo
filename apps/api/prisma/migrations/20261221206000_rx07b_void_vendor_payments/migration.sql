-- RX-07b: void a vendor payment entered by mistake (follow-up to RX-07).
-- The payment row stays (who voided it, when and why); its allocations stay
-- as history; the void's transaction gives the bills' `paid_amount` and the
-- supplier's `opening_paid` back and re-arms the accounting outbox, so the
-- projector reverses the payment's journal entry (RX-28/29 reversal rule).
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- Four nullable columns on vendor_payments: catalog-only, no rewrite. The
-- CHECK is added NOT VALID and then VALIDATEd (SHARE UPDATE EXCLUSIVE: reads
-- and writes continue); every existing row has all four NULL and passes.
--
-- Additive. No backfill. Rollback = rollback.sql (DROP the CHECK and the four
-- columns). Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "vendor_payments" ADD COLUMN     "void_reason" TEXT,
ADD COLUMN     "voided_at" TIMESTAMPTZ(3),
ADD COLUMN     "voided_by" TEXT,
ADD COLUMN     "voided_by_name" TEXT;

-- Voided means who, when and a reason; not voided means none of them.
ALTER TABLE "vendor_payments"
  ADD CONSTRAINT "vendor_payments_void_check"
    CHECK (("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
        OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL
            AND coalesce(btrim("void_reason"), '') <> '')) NOT VALID;
ALTER TABLE "vendor_payments" VALIDATE CONSTRAINT "vendor_payments_void_check";
