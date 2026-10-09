-- Finance phase A (finance-brief BE-FIN-02): one open cash drawer per
-- business (D5). `openDrawer` used to read-then-create, so two tablets could
-- open two sessions and cash landed in an arbitrary one.

-- 1. Close any duplicate open sessions first, or the unique index can't be
--    built. The earliest-opened session per business stays open (it is the
--    one cash was recorded into before); later duplicates are closed with a
--    note and no count, so they show in history as needing a look.
WITH ranked AS (
    SELECT "id",
           ROW_NUMBER() OVER (
               PARTITION BY "restaurant_id"
               ORDER BY "opened_at" ASC, "id" ASC
           ) AS rn
    FROM "cash_drawer_sessions"
    WHERE "status" = 'open'
)
UPDATE "cash_drawer_sessions" AS s
SET "status" = 'closed',
    "closed_at" = CURRENT_TIMESTAMP,
    "updated_at" = CURRENT_TIMESTAMP,
    "notes" = 'Closed automatically: another drawer session was already open (one open drawer per business). Not counted.'
FROM ranked
WHERE s."id" = ranked."id" AND ranked.rn > 1;

-- 2. At most one open session per business. Prisma can't model a partial
--    index, so it lives here only; a concurrent open hits P2002 and the API
--    answers 409 DRAWER_ALREADY_OPEN.
CREATE UNIQUE INDEX IF NOT EXISTS "cash_drawer_sessions_one_open"
    ON "cash_drawer_sessions"("restaurant_id") WHERE ("status" = 'open');
