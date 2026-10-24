-- ORD-4: a line return's credit note carries its own taxable value and tax
-- (the returned lines' values), instead of a pro-rata share of the invoice,
-- so GST reports reverse exactly the tax charged on the returned goods (a
-- mixed-rate bill, a bill with a delivery fee). Hand-authored.
--
-- Two NULLABLE columns on `refunds`, no default: a metadata-only change in
-- Postgres (no table rewrite, a brief ACCESS EXCLUSIVE lock). Existing rows
-- stay NULL = pro-rata, as before. Restart the API (or RECONNECT PgBouncer)
-- after applying: `refunds` gains columns. Not applied to staging/prod by
-- this PR.

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "credit_note_tax" DECIMAL(10,2),
ADD COLUMN     "credit_note_taxable" DECIMAL(10,2);
