-- Finance phase B (finance-brief BE-FIN-05 expenses, D9, BE-FIN-15, §5.3).
--
-- 1. Expense dates become calendar dates (D9): the day on the receipt, not an
--    instant, so a `YYYY-MM-DD` key never shifts with the timezone.
-- 2. Generated occurrences point at their repeating template
--    (`recurring_source_id`), unique per date, so the scheduler de-duplicates
--    on the link instead of title + category and a re-run is a no-op.
-- 3. The expense timeline keeps the rejection reason and who marked it paid,
--    instead of overwriting `notes` with the reason.

-- 1a. Rows written with a time of day (an ISO instant from the old client)
--     are moved to the calendar date they fall on in the business's own
--     timezone. Rows already at UTC midnight came from a bare `YYYY-MM-DD`
--     and keep that date. An unknown zone name is read as UTC.
UPDATE "expenses" AS e
SET "expense_date" = (
        (e."expense_date" AT TIME ZONE 'UTC') AT TIME ZONE
        CASE WHEN r."timezone" IN (SELECT "name" FROM pg_timezone_names)
             THEN r."timezone" ELSE 'UTC' END
    )::date
FROM "restaurants" AS r
WHERE r."id" = e."restaurant_id"
  AND e."expense_date"::time <> TIME '00:00:00';

UPDATE "expenses" AS e
SET "recurring_end_date" = (
        (e."recurring_end_date" AT TIME ZONE 'UTC') AT TIME ZONE
        CASE WHEN r."timezone" IN (SELECT "name" FROM pg_timezone_names)
             THEN r."timezone" ELSE 'UTC' END
    )::date
FROM "restaurants" AS r
WHERE r."id" = e."restaurant_id"
  AND e."recurring_end_date" IS NOT NULL
  AND e."recurring_end_date"::time <> TIME '00:00:00';

-- 1b. The columns themselves become DATE.
ALTER TABLE "expenses"
    ALTER COLUMN "expense_date" SET DATA TYPE DATE USING "expense_date"::date,
    ALTER COLUMN "recurring_end_date" SET DATA TYPE DATE USING "recurring_end_date"::date;

-- 2 + 3. New columns.
ALTER TABLE "expenses"
    ADD COLUMN "recurring_source_id" TEXT,
    ADD COLUMN "rejection_reason" TEXT,
    ADD COLUMN "paid_by" TEXT,
    ADD COLUMN "paid_at" TIMESTAMP(3);

-- 3. A rejected row's `notes` held the reason; keep it as the reason too.
UPDATE "expenses"
SET "rejection_reason" = "notes"
WHERE "status" = 'rejected' AND "rejection_reason" IS NULL;

-- 2. Link the occurrences the old scheduler generated (marked only by their
--    note) to the template they copied: same business, title and category,
--    a later date, and the template still repeating. When two templates
--    could match, the newest one before the occurrence wins. Rows that would
--    collide on (template, date) stay unlinked.
WITH candidates AS (
    SELECT o."id" AS occurrence_id,
           t."id" AS template_id,
           o."expense_date",
           ROW_NUMBER() OVER (
               PARTITION BY o."id"
               ORDER BY t."expense_date" DESC, t."created_at" DESC
           ) AS rn
    FROM "expenses" AS o
    JOIN "expenses" AS t
      ON t."restaurant_id" = o."restaurant_id"
     AND t."title" = o."title"
     AND t."category_id" = o."category_id"
     AND t."is_recurring" = true
     AND t."id" <> o."id"
     AND t."expense_date" < o."expense_date"
    WHERE o."is_recurring" = false
      AND o."notes" = 'Auto-generated from recurring expense'
),
chosen AS (
    SELECT occurrence_id, template_id,
           ROW_NUMBER() OVER (
               PARTITION BY template_id, "expense_date"
               ORDER BY occurrence_id
           ) AS dup
    FROM candidates
    WHERE rn = 1
)
UPDATE "expenses" AS e
SET "recurring_source_id" = chosen.template_id,
    "notes" = NULL
FROM chosen
WHERE e."id" = chosen.occurrence_id AND chosen.dup = 1;

-- CreateIndex
CREATE UNIQUE INDEX "expenses_recurring_source_id_expense_date_key"
    ON "expenses"("recurring_source_id", "expense_date");

-- AddForeignKey
ALTER TABLE "expenses"
    ADD CONSTRAINT "expenses_recurring_source_id_fkey" FOREIGN KEY ("recurring_source_id") REFERENCES "expenses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses"
    ADD CONSTRAINT "expenses_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
