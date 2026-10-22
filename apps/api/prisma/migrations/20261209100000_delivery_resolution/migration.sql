-- QA-5: staff's decision on a failed delivery (additive, nullable).
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "resolution" TEXT;
ALTER TABLE "deliveries" ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMP(3);
