import type { PoolConfig } from 'pg';
import { resolveDatabaseUrls } from './database-urls';

/**
 * node-postgres pool settings for the API's Prisma client (perf PR 1,
 * `docs/benchmarks/2026-10-10-throughput-tuning.md` §5).
 *
 * Every value has an env override; the defaults are what the capacity model
 * was measured with.
 *
 * | Env | Default | Why |
 * |---|---|---|
 * | `DATABASE_POOL_MAX` | 20 (12 with `DATABASE_PGBOUNCER`) | Per process. Direct: keep processes x max below Postgres `max_connections` (minus headroom). Behind PgBouncer these are client slots, cheap; PgBouncer's `default_pool_size` caps the server side. |
 * | `DATABASE_POOL_MIN` | 2 | Connections kept open through a lull, so the first burst after it doesn't open them all at once (a Windows backend spawn + SCRAM auth is tens to hundreds of ms each). Capped at max. |
 * | `DATABASE_POOL_IDLE_MS` | 60 000 | pg's default reaps an idle connection after 10 s, which is shorter than the think-time gaps between bursts. |
 * | `DATABASE_POOL_CONNECT_TIMEOUT_MS` | 5 000 | In pg this also bounds the wait for a free pooled connection. 30 s turned a short pile-up into a long one: every waiter held its HTTP request open. Matches Prisma's transaction `maxWait`. |
 * | `DATABASE_POOL_MAX_LIFETIME_S` | 1 800 | Recycle connections so backend memory and plan caches don't grow without bound. |
 *
 * TCP keepalive is on, so a connection a NAT or firewall dropped during a lull
 * is noticed instead of hanging the first query after it. `application_name`
 * is `luna-api-<pid>` (a `?application_name=` in `DATABASE_URL` wins), so
 * `pg_stat_activity` can be matched to a process's pool counters.
 *
 * The URL is `DATABASE_URL` (the pooler when PgBouncer is in front), with a
 * Prisma-style `?pgbouncer=true` removed; see `./database-urls.ts`.
 */
export function resolvePoolConfig(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
): PoolConfig {
  const urls = resolveDatabaseUrls(env);
  const max = resolvePoolMax(
    env.DATABASE_POOL_MAX,
    urls.pgbouncer ? PGBOUNCER_POOL_MAX : DIRECT_POOL_MAX,
  );
  return {
    connectionString: urls.pooled,
    max,
    min: Math.min(int(env.DATABASE_POOL_MIN, 2, 0), max),
    idleTimeoutMillis: int(env.DATABASE_POOL_IDLE_MS, 60_000, 1_000),
    connectionTimeoutMillis: int(
      env.DATABASE_POOL_CONNECT_TIMEOUT_MS,
      5_000,
      500,
    ),
    maxLifetimeSeconds: int(env.DATABASE_POOL_MAX_LIFETIME_S, 1_800, 0),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    application_name: `luna-api-${pid}`,
  };
}

const DIRECT_POOL_MAX = 20;
const PGBOUNCER_POOL_MAX = 12;

/**
 * pg pool size per process (`DATABASE_POOL_MAX`; default 20, or 12 behind
 * PgBouncer).
 */
export function resolvePoolMax(
  raw = process.env.DATABASE_POOL_MAX,
  fallback = DIRECT_POOL_MAX,
): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function int(raw: string | undefined, def: number, min: number): number {
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : def;
}

/**
 * Prisma's `query` event formats every statement with its parameters, which
 * carry customer PII (phones, names, addresses) and cost CPU on every query.
 * It is on only when `PRISMA_LOG_QUERIES` is `1`/`true`, whatever `NODE_ENV`
 * says: a preview or staging box that runs with `NODE_ENV=development` must
 * not log parameters by accident.
 */
export function prismaQueryLogEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = (env.PRISMA_LOG_QUERIES ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}
