-- RX-31b: void a customer receipt entered by mistake (follow-up to RX-31).
-- The receipt row stays (who voided it, when and why); its allocations stay
-- as history but no longer count (every read of what an invoice was paid
-- joins the receipt and skips voided ones); the void's transaction gives the
-- customer's opening balance back its `paid` share, takes drawer cash back
-- out of the same open session and re-arms the accounting outbox, so the
-- projector reverses the receipt's journal entry (RX-28 reversal rule).
-- Hand-authored (dev DB drift: never `prisma migrate dev`).
--
-- Three nullable columns on customer_receipts: catalog-only, no rewrite. The
-- CHECK is added NOT VALID and then VALIDATEd (SHARE UPDATE EXCLUSIVE: reads
-- and writes continue); every existing row has all three NULL and passes.
--
-- Additive. No backfill. Rollback = rollback.sql (DROP the CHECK and the
-- three columns). Not applied to staging/prod by this PR.

-- AlterTable
ALTER TABLE "customer_receipts" ADD COLUMN     "void_reason" TEXT,
ADD COLUMN     "voided_at" TIMESTAMPTZ(3),
ADD COLUMN     "voided_by" TEXT;

-- Voided means who, when and a reason; not voided means none of them.
ALTER TABLE "customer_receipts"
  ADD CONSTRAINT "customer_receipts_void_check"
    CHECK (("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
        OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL
            AND coalesce(btrim("void_reason"), '') <> '')) NOT VALID;
ALTER TABLE "customer_receipts" VALIDATE CONSTRAINT "customer_receipts_void_check";
