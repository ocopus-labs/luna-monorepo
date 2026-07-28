-- Corrects 20260720100000_add_ai_providers.
--
-- 1. api_keys.kind existed so assistant-minted keys could bypass the 5-key cap
--    and stay out of the settings list. The assistant now reuses the operator's
--    own key instead of minting any, so nothing would ever write 'ASSISTANT'.
-- 2. Provider credentials move to env vars; the table keeps only operator
--    intent (enabled) and health status.

-- DropIndex (redundant on Windows/PG since the column drop cascades, explicit for clarity)
DROP INDEX IF EXISTS "api_keys_restaurant_id_kind_is_active_idx";

-- AlterTable
ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "kind";

-- AlterTable
ALTER TABLE "ai_providers" DROP COLUMN IF EXISTS "api_key_enc";
