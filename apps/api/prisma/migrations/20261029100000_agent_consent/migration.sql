-- Assistant phase A (ai-assistant-api-keys brief BE-AI-03, D18): one
-- acknowledgement of the assistant's data disclosure per user per business
-- per disclosure version, with the provider list it named.
--
-- Hand-authored (dev DB drift: never `prisma migrate dev`). NOT applied to
-- staging/prod from this branch.

BEGIN;

CREATE TABLE "agent_consents" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "providers" JSONB NOT NULL,
    "acknowledged_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_consents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "agent_consents_user_id_restaurant_id_version_key"
  ON "agent_consents"("user_id", "restaurant_id", "version");
CREATE INDEX "agent_consents_restaurant_id_idx" ON "agent_consents"("restaurant_id");

ALTER TABLE "agent_consents"
  ADD CONSTRAINT "agent_consents_restaurant_id_fkey"
  FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_consents"
  ADD CONSTRAINT "agent_consents_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
