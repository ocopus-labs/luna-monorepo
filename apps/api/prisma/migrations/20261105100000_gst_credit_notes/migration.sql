-- GST credit-note numbers for refunds (CGST Rule 53 / Section 34).
--
-- A completed refund against an invoiced order gets a number from the
-- business's credit-note series (`INV2627/C000012`), one counter per business
-- per financial year per note kind. Existing refunds keep a NULL number: notes
-- already issued (as refunds) are not renumbered.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

ALTER TABLE "refunds"
  ADD COLUMN "credit_note_number" TEXT,
  ADD COLUMN "credit_note_financial_year" TEXT;

-- Unique per business. NULLs are distinct, so the many refunds without a
-- number don't collide.
CREATE UNIQUE INDEX "refunds_restaurant_id_credit_note_number_key"
  ON "refunds"("restaurant_id", "credit_note_number");

CREATE TABLE "gst_note_counters" (
  "restaurant_id" TEXT NOT NULL,
  "financial_year" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "last_number" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gst_note_counters_pkey"
    PRIMARY KEY ("restaurant_id", "financial_year", "kind"),
  CONSTRAINT "gst_note_counters_kind_check"
    CHECK ("kind" IN ('credit_note', 'debit_note'))
);

ALTER TABLE "gst_note_counters"
  ADD CONSTRAINT "gst_note_counters_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
