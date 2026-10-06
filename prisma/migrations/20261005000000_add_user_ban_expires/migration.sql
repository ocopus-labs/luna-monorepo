-- Ban expiry for the Better Auth admin plugin, which treats a ban with a past
-- `banExpires` as lifted at sign-in. Nullable: NULL is a permanent ban.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ban_expires" TIMESTAMP(3);
