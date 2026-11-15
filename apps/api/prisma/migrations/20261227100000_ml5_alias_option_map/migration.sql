-- ML-5: an adopted / shared item's option and variant ids, old -> new
-- (`{ "<old option or variant id>": "<brand option or variant id>" }`),
-- so open and offline orders citing the archived item still deduct stock
-- and price, and returns find bills from before the share.
ALTER TABLE "catalog_item_aliases"
  ADD COLUMN "option_map" JSONB NOT NULL DEFAULT '{}'::jsonb;
