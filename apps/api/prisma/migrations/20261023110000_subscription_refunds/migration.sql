-- Per-refund ledger for platform billing (money-path review P1-2/P1-3):
-- one row per Dodo refund, deduplicated by refund id, each with its own
-- date. Hand-authored (dev DB drift). NOT applied to staging/prod here.

BEGIN;


COMMIT;
