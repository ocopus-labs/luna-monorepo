-- RX-17b (retail-erp-plan §6 Lane C row 17): delta price book (v3).
-- A price-book row is either a full book (v1/v2, `base_revision` NULL: every
-- row before this migration) or a v3 delta: `pricing` holds only the item
-- entries changed since the full book of revision `base_revision` (same
-- business), and readers materialise base + delta (lib/sync/price-book.ts
-- `readPriceBookRow`). Retention keeps a base while a kept row refers to it.
-- Nullable, no default, no backfill: a metadata-only ALTER (no table rewrite,
-- brief ACCESS EXCLUSIVE lock). Existing rows are full books and replay
-- unchanged. No index: a base row is found by the primary key.
ALTER TABLE "menu_revisions" ADD COLUMN "base_revision" INTEGER;
