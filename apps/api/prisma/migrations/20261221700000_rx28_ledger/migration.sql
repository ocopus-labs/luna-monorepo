-- RX-28 (retail-erp-plan §6 Lane E): chart of accounts, double-entry journal
-- and the period lock. Hand-authored (dev DB drift: never `prisma migrate
-- dev`); the table statements are what `prisma7 migrate diff` generates for
-- the new LedgerAccount / JournalEntry / JournalLine / LedgerPeriodLock
-- models, plus SQL-only CHECKs and triggers:
--
--   * a DEFERRED constraint trigger refuses a commit in which any journal
--     entry has fewer than two lines, debits <> credits, a zero total, or a
--     line/account belonging to another business ("trial balance must
--     provably balance": every entry sums to zero, so every trial balance
--     does);
--   * journal entries and lines are append-only: UPDATE is refused, DELETE
--     only once the business row is gone (offboarding purge / cascade) or
--     under `luna.ledger_maintenance = on` (support only);
--   * an entry dated on or before the business's `locked_through` is refused
--     (`PERIOD_LOCKED`).
--
-- Four NEW, empty tables, plus three nullable/defaulted columns on
-- `accounting_outbox` (RX-01's table; a catalog-only change, no rewrite:
-- the defaults are constants). The FKs to
-- `businesses` take a SHARE ROW EXCLUSIVE lock on `businesses` only while
-- each empty table is validated (milliseconds).
--
-- Rollback = DROP TABLE journal_lines, journal_entries, ledger_accounts,
-- ledger_period_locks; ALTER TABLE accounting_outbox DROP COLUMN attempts,
-- DROP COLUMN next_attempt_at, DROP COLUMN last_error; DROP FUNCTION journal_entry_balance_check(),
-- journal_append_only(), journal_period_lock_check().
-- Not applied to staging/prod by this PR.

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "group_code" TEXT NOT NULL,
    "system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "entry_date" DATE NOT NULL,
    "document_date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "source_version" INTEGER NOT NULL DEFAULT 1,
    "unit_key" TEXT NOT NULL,
    "narration" TEXT NOT NULL,
    "reverses_entry_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "line_no" INTEGER NOT NULL,
    "debit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "party_type" TEXT,
    "party_id" TEXT,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_period_locks" (
    "business_id" TEXT NOT NULL,
    "locked_through" DATE NOT NULL,
    "locked_by" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_period_locks_pkey" PRIMARY KEY ("business_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_business_id_code_key" ON "ledger_accounts"("business_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_reverses_entry_id_key" ON "journal_entries"("reverses_entry_id");

-- CreateIndex
CREATE INDEX "journal_entries_business_id_entry_date_idx" ON "journal_entries"("business_id", "entry_date");

-- CreateIndex
CREATE INDEX "journal_entries_business_id_unit_key_idx" ON "journal_entries"("business_id", "unit_key");

-- CreateIndex
CREATE INDEX "journal_entries_business_id_source_type_source_id_idx" ON "journal_entries"("business_id", "source_type", "source_id");

-- CreateIndex
CREATE INDEX "journal_lines_business_id_account_id_idx" ON "journal_lines"("business_id", "account_id");

-- CreateIndex
CREATE INDEX "journal_lines_business_id_party_type_party_id_idx" ON "journal_lines"("business_id", "party_type", "party_id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_lines_entry_id_line_no_key" ON "journal_lines"("entry_id", "line_no");

-- AddForeignKey
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_period_locks" ADD CONSTRAINT "ledger_period_locks_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── accounting_outbox: projector retry state (RX-01's table) ────────────
-- A unit that fails is retried with backoff that survives a restart and
-- never holds the head of the queue (`attempts`, `next_attempt_at`,
-- `last_error`: an error class and short message, no document data).
ALTER TABLE "accounting_outbox"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_attempt_at" TIMESTAMP(3),
  ADD COLUMN "last_error" TEXT;

-- ── CHECKs (SQL only) ───────────────────────────────────────────────────

ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_type_check"
  CHECK ("type" IN ('asset', 'liability', 'equity', 'income', 'expense'));
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_code_check"
  CHECK ("code" ~ '^[a-z0-9_.:-]{1,120}$');

ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_kind_check"
  CHECK ("kind" IN ('posting', 'reversal')
         AND (("kind" = 'reversal') = ("reverses_entry_id" IS NOT NULL)));
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_currency_check"
  CHECK ("currency" ~ '^[A-Z]{3}$');
-- Keep in step with ACCOUNTING_DOC_TYPES (@ocopus/domain accounting.ts).
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_type_check"
  CHECK ("source_type" IN (
    'sales_invoice', 'sales_payment', 'credit_note', 'refund', 'return_credit',
    'customer_receipt', 'expense', 'purchase_bill', 'debit_note', 'vendor_payment',
    'transfer_challan', 'transfer_invoice', 'stock_adjustment'));

ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_amount_check"
  CHECK ("debit" >= 0 AND "credit" >= 0
         AND (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0)));
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_party_check"
  CHECK (("party_type" IS NULL OR "party_type" IN ('customer', 'supplier'))
         AND ("party_id" IS NULL OR "party_type" IS NOT NULL));

-- ── Every entry balances (deferred to commit) ───────────────────────────

CREATE OR REPLACE FUNCTION "journal_entry_balance_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_id TEXT;
  v_business TEXT;
  v_dr NUMERIC;
  v_cr NUMERIC;
  v_n INTEGER;
  v_foreign INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    v_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_id := OLD.entry_id;
  ELSE
    v_id := NEW.entry_id;
  END IF;
  SELECT business_id INTO v_business FROM journal_entries WHERE id = v_id;
  -- The entry went with its business (cascade): nothing left to check.
  IF v_business IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(l.debit), 0), COALESCE(SUM(l.credit), 0), COUNT(*),
         COUNT(*) FILTER (WHERE l.business_id <> v_business
                             OR a.business_id IS DISTINCT FROM v_business)
    INTO v_dr, v_cr, v_n, v_foreign
    FROM journal_lines l
    LEFT JOIN ledger_accounts a ON a.id = l.account_id
   WHERE l.entry_id = v_id;
  IF v_n < 2 OR v_dr <> v_cr OR v_dr = 0 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED: entry % has % line(s), debits %, credits %',
      v_id, v_n, v_dr, v_cr USING ERRCODE = '23514';
  END IF;
  -- A reversal must cancel a posting of the same business (nested IF:
  -- plpgsql doesn't short-circuit, and a line row has no such field).
  IF TG_TABLE_NAME = 'journal_entries' THEN
    IF NEW.reverses_entry_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM journal_entries r
                       WHERE r.id = NEW.reverses_entry_id AND r.business_id = v_business
                         AND r.kind = 'posting') THEN
      RAISE EXCEPTION 'JOURNAL_FOREIGN_LINE: reversal % names a posting of another business (or a reversal)', v_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  IF v_foreign > 0 THEN
    RAISE EXCEPTION 'JOURNAL_FOREIGN_LINE: entry % has a line or account of another business', v_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "journal_entries_balanced"
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "journal_entry_balance_check"();

CREATE CONSTRAINT TRIGGER "journal_lines_balanced"
  AFTER INSERT OR UPDATE OR DELETE ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "journal_entry_balance_check"();

-- ── Append-only ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION "journal_append_only"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_setting('luna.ledger_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- The offboarding purge / a business delete cascades: allowed once the
  -- business row is gone.
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM businesses WHERE id = OLD.business_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'JOURNAL_APPEND_ONLY: % on % is refused; post a reversal instead',
    TG_OP, TG_TABLE_NAME USING ERRCODE = '55000';
END $$;

CREATE TRIGGER "journal_entries_append_only"
  BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();

CREATE TRIGGER "journal_lines_append_only"
  BEFORE UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();

-- ── Closed periods refuse postings ──────────────────────────────────────

CREATE OR REPLACE FUNCTION "journal_period_lock_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_through DATE;
BEGIN
  SELECT locked_through INTO v_through
    FROM ledger_period_locks WHERE business_id = NEW.business_id;
  IF v_through IS NOT NULL AND NEW.entry_date <= v_through THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: the books are closed through %; entry dated %',
      v_through, NEW.entry_date USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "journal_entries_period_lock"
  BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION "journal_period_lock_check"();
