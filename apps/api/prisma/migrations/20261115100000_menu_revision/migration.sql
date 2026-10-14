-- BE-READ-02 (read-layer-brief §12): a monotonic catalog revision on the menu
-- record, bumped in the same transaction as every catalog write (items,
-- categories, modifier groups, quick groups, POS layout; favorites excluded).
-- Clients compare it with the `catalog:changed` socket event and the
-- sync-state endpoint to refetch the menu only when it moved. Additive only.
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
