import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * perf PR 3: the API runs behind PgBouncer in transaction mode, where a
 * server connection belongs to a client only for one transaction. Anything
 * that lives on a *session* silently breaks there: it sticks to whichever
 * server connection ran it, is invisible to the client's next statement, and
 * leaks to some other client later.
 *
 * This scans the runtime code (`src/`, not specs) and fails on the session
 * features we don't use today, so a new one is a conscious decision (route it
 * over DIRECT_DATABASE_URL, see src/lib/db/database-urls.ts) instead of a
 * production-only bug. Transaction-scoped equivalents are fine and in use:
 * `pg_advisory_xact_lock`, `set_config(…, true)`, `SET LOCAL`,
 * `FOR UPDATE [SKIP LOCKED]` inside `$transaction`.
 */
const SRC = join(__dirname, '..', '..');

const FORBIDDEN: Array<{
  what: string;
  re: RegExp;
  bad: string;
  ok?: string;
}> = [
  {
    what: 'session advisory lock (use pg_advisory_xact_lock inside $transaction)',
    re: /pg_(?:try_)?advisory_lock(?:_shared)?\s*\(|pg_advisory_unlock/i,
    bad: 'SELECT pg_try_advisory_lock(hashtext(${k}))',
    ok: 'SELECT pg_advisory_xact_lock(hashtext(${k}))',
  },
  {
    what: 'LISTEN/UNLISTEN (needs a session connection)',
    re: /\b(?:UN)?LISTEN\s+["\w]/,
    bad: 'await client.query(`LISTEN order_events`)',
  },
  {
    what: 'session-level set_config (third argument must be true)',
    re: /set_config\s*\([^)]*,\s*false\s*\)/i,
    bad: "SELECT set_config('luna.audit_maintenance', 'on', false)",
    ok: "SELECT set_config('luna.audit_maintenance', 'on', true)",
  },
  {
    what: 'session SET (use SET LOCAL inside a transaction)',
    re: /[`'"]\s*SET\s+(?!LOCAL\b|TRANSACTION\b)(?:SESSION\s+)?(?:search_path|role|statement_timeout|lock_timeout|idle_in_transaction_session_timeout|application_name|timezone|time\s+zone|work_mem|"?[a-z_]+\.[a-z_]+"?)\b/i,
    bad: 'tx.$executeRawUnsafe(`SET statement_timeout = 5000`)',
    ok: 'tx.$executeRawUnsafe(`SET LOCAL statement_timeout = 5000`)',
  },
  {
    what: 'SQL-level PREPARE (use the driver)',
    re: /[`'"]\s*PREPARE\s+\w+/i,
    bad: "query('PREPARE q AS SELECT 1')",
  },
  {
    what: 'cursor WITH HOLD (outlives the transaction)',
    re: /WITH\s+HOLD/i,
    bad: 'DECLARE c CURSOR WITH HOLD FOR SELECT 1',
  },
  {
    what: 'temporary table outside a migration',
    re: /CREATE\s+(?:LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE/i,
    bad: 'CREATE TEMP TABLE x AS SELECT 1',
  },
];

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (
      name.endsWith('.ts') &&
      !name.endsWith('.spec.ts') &&
      !name.endsWith('.d.ts')
    )
      out.push(p);
  }
  return out;
}

describe('transaction-pooling safety (PgBouncer)', () => {
  const sources = files(SRC).map((p) => ({
    path: relative(SRC, p).replace(/\\/g, '/'),
    text: readFileSync(p, 'utf8'),
  }));

  it('scans the runtime code', () => {
    expect(sources.length).toBeGreaterThan(500);
  });

  it.each(FORBIDDEN)(
    'the $what check catches its example',
    ({ re, bad, ok }) => {
      expect(re.test(bad)).toBe(true);
      if (ok) expect(re.test(ok)).toBe(false);
    },
  );

  it.each(FORBIDDEN)('no $what', ({ re }) => {
    const hits = sources
      .filter((s) => s.path !== 'lib/db/transaction-pooling-safety.spec.ts')
      .flatMap((s) =>
        s.text
          .split('\n')
          .map((line, i) => ({ line, i }))
          // Comments may name the feature (this file's header does).
          .filter(({ line }) => !/^\s*(\*|\/\/)/.test(line) && re.test(line))
          .map(({ i }) => `${s.path}:${i + 1}`),
      );
    expect(hits).toEqual([]);
  });

  it('every advisory lock in use is transaction-scoped', () => {
    const xact = sources.filter((s) => /pg_advisory_xact_lock/.test(s.text));
    // rollup, stock availability, campaigns, remote approval, api keys,
    // schedule, billing, team invitations, …: all inside $transaction.
    expect(xact.length).toBeGreaterThanOrEqual(5);
  });

  it('cron locks are Redis leases, not Postgres locks', () => {
    const lock = sources.find(
      (s) => s.path === 'lib/locks/distributed-lock.ts',
    );
    expect(lock).toBeDefined();
    expect(lock?.text).toMatch(/from 'ioredis'/);
    expect(lock?.text).not.toMatch(/prisma|from 'pg'/i);
  });
});
