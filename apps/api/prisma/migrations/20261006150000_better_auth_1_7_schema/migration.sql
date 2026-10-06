-- Better Auth 1.7.x schema (the upgrade landed in PR #44 without these).
-- Better Auth's adapter writes and selects every field its plugins declare;
-- missing columns 500 every auth call that touches the model and break
-- `twoFactor.create`. Verified against node_modules/better-auth 1.7.7
-- (getAuthTables over the staff and customer configs) by
-- src/lib/auth/better-auth-schema.spec.ts.
--
-- twoFactor plugin: TOTP verification state and brute-force lockout.
-- Existing rows were enabled by the old flow, which only stored a secret once
-- the user had verified it, so they default to verified = true.
ALTER TABLE "two_factor" ADD COLUMN IF NOT EXISTS "verified" BOOLEAN DEFAULT true;
ALTER TABLE "two_factor" ADD COLUMN IF NOT EXISTS "failed_verification_count" INTEGER DEFAULT 0;
ALTER TABLE "two_factor" ADD COLUMN IF NOT EXISTS "locked_until" TIMESTAMP(3);

-- admin plugin: the impersonating admin on an impersonation session. The
-- session table's columns are camelCase (Better Auth defaults), so this one is too.
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "impersonatedBy" TEXT;

-- @dodopayments/better-auth (enabled when DODO_PAYMENTS_API_KEY is set):
-- `createCustomerOnSignUp` stores the Dodo customer id on the user.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "dodo_customer_id" TEXT;
