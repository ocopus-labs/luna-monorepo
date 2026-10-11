-- Assistant phase B (BE-AI-16 follow-up): tool-call audit rows now outlive
-- their conversation (SET NULL in 20261031100000_assistant_allowance), so
-- they get their own tenant foreign key and go with the business.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

-- Rows whose business no longer exists cannot be kept (there is no tenant to
-- audit); none should exist, since sessions cascaded with the business.
DELETE FROM "agent_tool_calls" t
  WHERE NOT EXISTS (SELECT 1 FROM "restaurants" r WHERE r."id" = t."restaurant_id");

ALTER TABLE "agent_tool_calls"
  ADD CONSTRAINT "agent_tool_calls_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
