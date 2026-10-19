/**
 * perf PR 3: the Prisma CLI (migrate deploy, db execute, migrate resolve)
 * must reach Postgres itself, never PgBouncer: prisma7.config.ts prefers
 * DIRECT_DATABASE_URL and falls back to DATABASE_URL.
 */
describe('prisma7.config.ts datasource', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
    jest.resetModules();
  });

  function load(): { datasource?: { url?: string } } {
    let cfg: { datasource?: { url?: string } } = {};
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('../../../prisma7.config');
      cfg = mod.default ?? mod;
    });
    return cfg;
  }

  it('uses DIRECT_DATABASE_URL when set', () => {
    process.env.DATABASE_URL = 'postgres://u:p@pgbouncer:6432/pos';
    process.env.DIRECT_DATABASE_URL = 'postgres://u:p@db:5432/pos';
    expect(load().datasource?.url).toBe('postgres://u:p@db:5432/pos');
  });

  it('falls back to DATABASE_URL (today) when DIRECT_DATABASE_URL is unset or blank', () => {
    process.env.DATABASE_URL = 'postgres://u:p@db:5432/pos';
    delete process.env.DIRECT_DATABASE_URL;
    expect(load().datasource?.url).toBe('postgres://u:p@db:5432/pos');
    process.env.DIRECT_DATABASE_URL = '  ';
    expect(load().datasource?.url).toBe('postgres://u:p@db:5432/pos');
  });
});
