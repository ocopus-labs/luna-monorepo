/**
 * Which Postgres URL each kind of work uses (perf PR 3, PgBouncer).
 *
 * | Env | Default | Used by |
 * |---|---|---|
 * | `DATABASE_URL` | required | The API at runtime: Prisma's pg pool. Point it at PgBouncer (transaction mode) in production. |
 * | `DIRECT_DATABASE_URL` | `DATABASE_URL` | Work that must reach Postgres itself, not a transaction pooler: `prisma7 migrate deploy` / `db execute` (prisma7.config.ts), maintenance scripts, and anything that needs a session (`LISTEN`, session advisory locks, session `SET`). The API runtime has none of those today. |
 * | `DATABASE_PGBOUNCER` | off | Declares that `DATABASE_URL` is a transaction pooler. Changes the `DATABASE_POOL_MAX` default 20 → 12. A `?pgbouncer=true` on `DATABASE_URL` (the Prisma 5/6 flag, which does nothing with the pg driver adapter) means the same and is removed before the URL reaches pg. |
 *
 * With none of these set the API connects to `DATABASE_URL` directly with 20
 * connections per process and named prepared statements (on by default since
 * 2026-10-19, user decision; `DATABASE_PREPARED_STATEMENTS=0` turns them off).
 */

export interface DatabaseUrls {
  /** Runtime URL (the pooler when PgBouncer is in front). */
  pooled: string;
  /** Session-capable URL: migrations, scripts, LISTEN, session locks. */
  direct: string;
  /** `DATABASE_URL` is a transaction pooler (PgBouncer). */
  pgbouncer: boolean;
}

export function resolveDatabaseUrls(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseUrls {
  const raw = env.DATABASE_URL ?? '';
  const { url: pooled, flagged } = stripPgbouncerFlag(raw);
  const direct = (env.DIRECT_DATABASE_URL ?? '').trim() || pooled;
  return {
    pooled,
    direct,
    pgbouncer: flagged || bool(env.DATABASE_PGBOUNCER),
  };
}

/** `DATABASE_URL` points at a transaction pooler (see {@link resolveDatabaseUrls}). */
export function pgbouncerMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveDatabaseUrls(env).pgbouncer;
}

/**
 * Named (server-side prepared) statements: `DATABASE_PREPARED_STATEMENTS`
 * `1`/`true` or `0`/`false`; unset means on, direct or behind PgBouncer
 * (user decision 2026-10-19: they cut Postgres CPU per request ~38 % in the
 * perf PR 3 benchmark).
 *
 * Behind PgBouncer they need PgBouncer >= 1.21 with `max_prepared_statements`
 * > 0 (infra/pgbouncer/pgbouncer.ini sets 200); with an older pooler or 0
 * there, set this to 0 or queries fail with "prepared statement ... does not
 * exist". On a direct connection each Postgres backend keeps every statement
 * it has prepared until the pool recycles it (`DATABASE_POOL_MAX_LIFETIME_S`).
 */
export function preparedStatementsEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = (env.DATABASE_PREPARED_STATEMENTS ?? '').trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return true;
}

/**
 * Removes `pgbouncer=true` from a connection URL's query string. Any other
 * URL is returned untouched, byte for byte.
 */
export function stripPgbouncerFlag(raw: string): {
  url: string;
  flagged: boolean;
} {
  if (!/[?&]pgbouncer=/i.test(raw)) return { url: raw, flagged: false };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { url: raw, flagged: false };
  }
  const value = parsed.searchParams.get('pgbouncer');
  parsed.searchParams.delete('pgbouncer');
  return { url: parsed.toString(), flagged: bool(value ?? undefined) };
}

function bool(raw: string | undefined): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}
