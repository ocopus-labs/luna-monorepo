import {
  preparedStatementsEnabled,
  pgbouncerMode,
  resolveDatabaseUrls,
  resolvePoolConfig,
  stripPgbouncerFlag,
} from './index';

/**
 * Connection routing (perf PR 3): DATABASE_URL is the runtime (pooled) URL,
 * DIRECT_DATABASE_URL the session-capable one, and with neither PgBouncer env
 * set nothing changes.
 */
describe('resolveDatabaseUrls', () => {
  const direct = 'postgresql://app:pw@db:5432/pos';
  const pooled = 'postgresql://app:pw@pgbouncer:6432/pos';

  it('no PgBouncer env: one URL for everything, untouched, direct mode', () => {
    expect(resolveDatabaseUrls({ DATABASE_URL: direct })).toEqual({
      pooled: direct,
      direct,
      pgbouncer: false,
    });
  });

  it('DIRECT_DATABASE_URL is the session URL; DATABASE_URL stays the runtime URL', () => {
    expect(
      resolveDatabaseUrls({
        DATABASE_URL: pooled,
        DIRECT_DATABASE_URL: direct,
        DATABASE_PGBOUNCER: '1',
      }),
    ).toEqual({ pooled, direct, pgbouncer: true });
  });

  it('a blank DIRECT_DATABASE_URL falls back to DATABASE_URL', () => {
    expect(
      resolveDatabaseUrls({ DATABASE_URL: direct, DIRECT_DATABASE_URL: '  ' })
        .direct,
    ).toBe(direct);
  });

  it('DATABASE_PGBOUNCER accepts 1/true only', () => {
    for (const v of ['1', 'true', 'TRUE', ' 1 ']) {
      expect(
        pgbouncerMode({ DATABASE_URL: pooled, DATABASE_PGBOUNCER: v }),
      ).toBe(true);
    }
    for (const v of ['', '0', 'false', 'yes', undefined]) {
      expect(
        pgbouncerMode({ DATABASE_URL: pooled, DATABASE_PGBOUNCER: v }),
      ).toBe(false);
    }
  });

  it('?pgbouncer=true means PgBouncer mode and never reaches pg', () => {
    const urls = resolveDatabaseUrls({
      DATABASE_URL: `${pooled}?pgbouncer=true&sslmode=require`,
    });
    expect(urls.pgbouncer).toBe(true);
    expect(urls.pooled).toBe(`${pooled}?sslmode=require`);
    expect(urls.direct).toBe(`${pooled}?sslmode=require`);
  });

  it('?pgbouncer=false is removed but does not switch the mode on', () => {
    expect(stripPgbouncerFlag(`${pooled}?pgbouncer=false`)).toEqual({
      url: pooled,
      flagged: false,
    });
  });

  it('a URL without the flag is returned byte for byte (even an unusual one)', () => {
    for (const u of [
      direct,
      'postgres://u:p%40ss@localhost/pos?application_name=x',
      'not a url',
      '',
    ]) {
      expect(stripPgbouncerFlag(u)).toEqual({ url: u, flagged: false });
    }
  });
});

describe('preparedStatementsEnabled', () => {
  it('defaults: on direct and behind PgBouncer', () => {
    expect(preparedStatementsEnabled({ DATABASE_URL: 'postgres://x/db' })).toBe(
      true,
    );
    expect(
      preparedStatementsEnabled({
        DATABASE_URL: 'postgres://x/db',
        DATABASE_PGBOUNCER: '1',
      }),
    ).toBe(true);
  });

  it('DATABASE_PREPARED_STATEMENTS overrides either way', () => {
    expect(
      preparedStatementsEnabled({
        DATABASE_PGBOUNCER: '1',
        DATABASE_PREPARED_STATEMENTS: '0',
      }),
    ).toBe(false);
    expect(
      preparedStatementsEnabled({ DATABASE_PREPARED_STATEMENTS: 'true' }),
    ).toBe(true);
    expect(
      preparedStatementsEnabled({
        DATABASE_URL: 'postgres://x/db',
        DATABASE_PREPARED_STATEMENTS: '0',
      }),
    ).toBe(false);
    // Nonsense falls back to the mode default.
    expect(
      preparedStatementsEnabled({
        DATABASE_PGBOUNCER: '1',
        DATABASE_PREPARED_STATEMENTS: 'maybe',
      }),
    ).toBe(true);
  });
});

describe('resolvePoolConfig under PgBouncer', () => {
  it('uses the pooled URL and 12 connections per process by default', () => {
    const cfg = resolvePoolConfig(
      {
        DATABASE_URL: 'postgres://u:p@pgb:6432/pos?pgbouncer=true',
        DIRECT_DATABASE_URL: 'postgres://u:p@db:5432/pos',
      },
      7,
    );
    expect(cfg.connectionString).toBe('postgres://u:p@pgb:6432/pos');
    expect(cfg.max).toBe(12);
    expect(cfg.application_name).toBe('luna-api-7');
  });

  it('DATABASE_POOL_MAX still wins', () => {
    expect(
      resolvePoolConfig({ DATABASE_PGBOUNCER: '1', DATABASE_POOL_MAX: '30' }, 1)
        .max,
    ).toBe(30);
  });

  it('direct mode keeps 20 (today)', () => {
    expect(resolvePoolConfig({ DATABASE_URL: 'postgres://x/db' }, 1).max).toBe(
      20,
    );
  });
});
