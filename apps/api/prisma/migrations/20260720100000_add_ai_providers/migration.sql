-- AI assistant: platform-level provider config + model catalog,
-- and an ApiKey discriminator so assistant-minted keys stay out of the
-- operator-facing list and the 5-active-key-per-business cap.

-- AlterTable
ALTER TABLE "api_keys" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'USER';

-- CreateIndex
CREATE INDEX "api_keys_restaurant_id_kind_is_active_idx" ON "api_keys"("restaurant_id", "kind", "is_active");

-- CreateTable
CREATE TABLE "ai_providers" (
    "slug" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "modalities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "api_key_enc" TEXT,
    "base_url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NO_KEY',
    "last_error" TEXT,
    "last_check_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "ai_models" (
    "id" TEXT NOT NULL,
    "provider_slug" TEXT NOT NULL,
    "model_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "is_free" BOOLEAN NOT NULL DEFAULT false,
    "context_window" INTEGER,
    "supports_tools" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_models_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_models_provider_slug_idx" ON "ai_models"("provider_slug");

-- CreateIndex
CREATE INDEX "ai_models_modality_enabled_idx" ON "ai_models"("modality", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "ai_models_provider_slug_model_id_key" ON "ai_models"("provider_slug", "model_id");

-- AddForeignKey
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_provider_slug_fkey" FOREIGN KEY ("provider_slug") REFERENCES "ai_providers"("slug") ON DELETE CASCADE ON UPDATE CASCADE;
