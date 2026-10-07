-- BE-TBL-05: stable, rotatable table QR token.
ALTER TABLE "tables" ADD COLUMN IF NOT EXISTS "qr_token" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "tables_qr_token_key" ON "tables"("qr_token");

-- BE-TBL-06: the table a waitlist party was seated at.
ALTER TABLE "waitlist_entries" ADD COLUMN IF NOT EXISTS "table_id" TEXT;
CREATE INDEX IF NOT EXISTS "waitlist_entries_table_id_idx" ON "waitlist_entries"("table_id");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'waitlist_entries_table_id_fkey'
  ) THEN
    ALTER TABLE "waitlist_entries"
      ADD CONSTRAINT "waitlist_entries_table_id_fkey"
      FOREIGN KEY ("table_id") REFERENCES "tables"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
