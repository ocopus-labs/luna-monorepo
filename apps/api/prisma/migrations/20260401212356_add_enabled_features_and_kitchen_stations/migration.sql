-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "enabled_features" TEXT[] DEFAULT ARRAY[]::TEXT[];
