-- Compliance PR-6: database role split for staging/production (OPTIONAL;
-- docs/compliance/audit-log-integrity.md "Database roles").
--
-- NOT for the dev database `pos`, and not run by `prisma migrate deploy`.
-- Run it as the schema owner (the role `migrate deploy` uses) after the
-- breach_readiness migration:
--
--   psql "$OWNER_URL" -v ON_ERROR_STOP=1 \
--     -v app_password="$LUNA_APP_PASSWORD" \
--     -v retention_password="$LUNA_RETENTION_PASSWORD" \
--     -f docs/compliance/sql/audit-roles.sql
--
-- Passwords come from the secrets manager as psql variables; nothing is
-- stored here. Re-runnable: roles are created only when missing, grants are
-- idempotent. Afterwards point the API's DATABASE_URL at luna_app and keep
-- the owner URL for migrations only.

\set ON_ERROR_STOP on

-- ── Roles ───────────────────────────────────────────────────────────────
SELECT format('CREATE ROLE luna_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'luna_app') \gexec
SELECT format('CREATE ROLE luna_retention LOGIN PASSWORD %L', :'retention_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'luna_retention') \gexec

-- Neither role may own objects, create schemas or bypass row checks.
ALTER ROLE luna_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
ALTER ROLE luna_retention NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

SELECT format('GRANT CONNECT ON DATABASE %I TO luna_app, luna_retention', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO luna_app, luna_retention;

-- ── The app: full DML on business tables, append-only on audit ─────────
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO luna_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO luna_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO luna_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO luna_app;

REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs" FROM luna_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "platform_audit_logs" FROM luna_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "audit_chain_heads" FROM luna_app;
GRANT SELECT, INSERT ON "audit_logs", "platform_audit_logs" TO luna_app;
-- RX-34: the franchise audit is append-only the same way.
REVOKE UPDATE, DELETE, TRUNCATE ON "franchise_audit_logs" FROM luna_app;
GRANT SELECT, INSERT ON "franchise_audit_logs" TO luna_app;
GRANT SELECT ON "audit_chain_heads" TO luna_app;
-- The breach register is append-mostly too: notices are never edited.
REVOKE UPDATE, DELETE, TRUNCATE ON "security_incident_notices" FROM luna_app;
REVOKE DELETE, TRUNCATE ON "security_incidents" FROM luna_app;

-- Sealing and verifying happen inside SECURITY DEFINER functions owned by
-- the schema owner, so the app needs EXECUTE only.
GRANT EXECUTE ON FUNCTION audit_chain_seal(text, integer) TO luna_app;
GRANT EXECUTE ON FUNCTION platform_audit_chain_seal(integer) TO luna_app;
GRANT EXECUTE ON FUNCTION audit_chain_verify(text) TO luna_app;
GRANT EXECUTE ON FUNCTION platform_audit_chain_verify() TO luna_app;
GRANT EXECUTE ON FUNCTION franchise_audit_chain_seal(text, integer) TO luna_app;
GRANT EXECUTE ON FUNCTION franchise_audit_chain_verify(text) TO luna_app;

-- ── Retention: purge audit rows past the term, nothing else ────────────
-- Only through audit_chain_purge(business, before): it deletes the chain
-- prefix older than `before`, and the audit_logs_guard trigger still refuses
-- any row inside the one-year term. No direct DELETE grant, so the purge
-- can't punch holes in the middle of a chain.
GRANT SELECT ON "audit_logs" TO luna_retention;
GRANT EXECUTE ON FUNCTION audit_chain_purge(text, timestamp) TO luna_retention;

-- ── Check ───────────────────────────────────────────────────────────────
SELECT grantee, table_name, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE grantee IN ('luna_app', 'luna_retention')
  AND table_name IN ('audit_logs', 'platform_audit_logs', 'franchise_audit_logs', 'audit_chain_heads')
GROUP BY grantee, table_name
ORDER BY grantee, table_name;
