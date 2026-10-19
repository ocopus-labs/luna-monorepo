/**
 * What PrismaService hands the pg adapter (perf PR 3): no statement names
 * unless prepared statements are on (PgBouncer mode or explicit), and the
 * pool always gets the runtime URL.
 */
const ctorCalls: Array<{ pool: any; options: any }> = [];

jest.mock('@prisma/adapter-pg', () => {
  const actual = jest.requireActual('@prisma/adapter-pg');
  return {
    ...actual,
    PrismaPg: jest.fn().mockImplementation((pool: any, options: any) => {
      ctorCalls.push({ pool, options });
      return new actual.PrismaPg(pool, options);
    }),
  };
});

import { PrismaService } from './prisma.service';

const KEYS = [
  'DATABASE_URL',
  'DIRECT_DATABASE_URL',
  'DATABASE_PGBOUNCER',
  'DATABASE_PREPARED_STATEMENTS',
  'DATABASE_POOL_MAX',
] as const;

describe('PrismaService adapter wiring', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    ctorCalls.length = 0;
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('PgBouncer env unset: direct URL, pool 20, no statement names (today)', () => {
    process.env.DATABASE_URL = 'postgres://u:p@db:5432/pos';
    new PrismaService();
    expect(ctorCalls).toHaveLength(1);
    const { pool, options } = ctorCalls[0];
    expect(options).toEqual({ disposeExternalPool: true });
    expect(pool.options.connectionString).toBe('postgres://u:p@db:5432/pos');
    expect(pool.options.max).toBe(20);
  });

  it('PgBouncer mode: pooled URL, pool 12, statement names on', () => {
    process.env.DATABASE_URL = 'postgres://u:p@pgb:6432/pos?pgbouncer=true';
    process.env.DIRECT_DATABASE_URL = 'postgres://u:p@db:5432/pos';
    new PrismaService();
    const { pool, options } = ctorCalls[0];
    expect(pool.options.connectionString).toBe('postgres://u:p@pgb:6432/pos');
    expect(pool.options.max).toBe(12);
    expect(typeof options.statementNameGenerator).toBe('function');
    expect(options.statementNameGenerator({ sql: 'SELECT 1' })).toMatch(
      /^luna_/,
    );
    expect(options.statementNameGenerator({ sql: 'BEGIN' })).toBeUndefined();
  });

  it('PgBouncer mode with DATABASE_PREPARED_STATEMENTS=0: no names (old pooler)', () => {
    process.env.DATABASE_URL = 'postgres://u:p@pgb:6432/pos';
    process.env.DATABASE_PGBOUNCER = '1';
    process.env.DATABASE_PREPARED_STATEMENTS = '0';
    new PrismaService();
    expect(ctorCalls[0].options).toEqual({ disposeExternalPool: true });
  });
});
