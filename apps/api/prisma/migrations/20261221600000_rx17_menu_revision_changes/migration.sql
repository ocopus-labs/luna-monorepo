-- RX-17 (CAT-10a, retail-erp-plan §6 Lane C): delta catalog sync.
-- Each price-book row records which item wire ids its revision changed, so
-- `GET …/menu/changes?since=R` can send only those items. NULL = not
-- recorded (every row before this migration, franchise joins/leaves, brand
-- writes, imports over 5,000 items): a device asking across such a revision
-- refetches the full menu. Nullable, no default, no backfill: a metadata-only
-- ALTER (no table rewrite, brief ACCESS EXCLUSIVE lock). The range read uses
-- the primary key (business_id, revision); no new index.
ALTER TABLE "menu_revisions" ADD COLUMN "changes" JSONB;
