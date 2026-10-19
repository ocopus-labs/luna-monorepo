import {
  STATEMENT_NAME_PREFIX,
  createStatementNameGenerator,
  preparedStatementsMax,
  statementName,
} from './index';

describe('statementName', () => {
  it('is stable, distinct per text, and a valid short identifier', () => {
    const a = statementName('SELECT 1');
    expect(statementName('SELECT 1')).toBe(a);
    expect(statementName('SELECT 2')).not.toBe(a);
    expect(a.startsWith(STATEMENT_NAME_PREFIX)).toBe(true);
    // Postgres truncates identifiers past 63 bytes; two names must never
    // collide by truncation.
    expect(Buffer.byteLength(a)).toBeLessThanOrEqual(63);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('createStatementNameGenerator', () => {
  const q = (sql: string) => ({ sql });

  it('names data statements (incl. CTEs and parenthesised selects)', () => {
    const gen = createStatementNameGenerator();
    const sqls = [
      'SELECT "id" FROM "orders" WHERE "restaurant_id" = $1',
      '  insert into "change_log" values ($1)',
      'UPDATE "outbox_events" SET "processed" = true WHERE "id" = $1',
      'DELETE FROM "x" WHERE "id" = $1',
      'WITH snap AS (SELECT 1) SELECT * FROM snap',
      '(SELECT 1) UNION (SELECT 2)',
      'VALUES (1)',
    ];
    for (const sql of sqls) {
      expect(gen(q(sql))).toBe(statementName(sql));
    }
    expect(gen.size).toBe(sqls.length);
  });

  it('leaves transaction control and session commands unnamed', () => {
    const gen = createStatementNameGenerator();
    for (const sql of [
      'BEGIN',
      'COMMIT',
      'ROLLBACK',
      'SAVEPOINT prisma_sp_1',
      'RELEASE SAVEPOINT prisma_sp_1',
      'ROLLBACK TO SAVEPOINT prisma_sp_1',
      'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
      'SHOW server_version',
      'selection', // a word that merely starts like SELECT
    ]) {
      expect(gen(q(sql))).toBeUndefined();
    }
    expect(gen.size).toBe(0);
  });

  it('leaves very long texts unnamed', () => {
    const gen = createStatementNameGenerator({ maxSqlLength: 50 });
    expect(gen(q(`SELECT ${'1,'.repeat(40)}1`))).toBeUndefined();
    expect(gen(q('SELECT 1'))).toBeDefined();
  });

  it('stops naming new texts at the cap but keeps naming the ones it has', () => {
    const gen = createStatementNameGenerator({ maxStatements: 2 });
    const a = gen(q('SELECT 1'));
    const b = gen(q('SELECT 2'));
    expect(gen(q('SELECT 3'))).toBeUndefined();
    expect(gen(q('SELECT 1'))).toBe(a);
    expect(gen(q('SELECT 2'))).toBe(b);
    expect(gen.size).toBe(2);
  });

  it('DATABASE_PREPARED_STATEMENTS_MAX defaults to 1000', () => {
    expect(preparedStatementsMax({})).toBe(1_000);
    expect(
      preparedStatementsMax({ DATABASE_PREPARED_STATEMENTS_MAX: '50' }),
    ).toBe(50);
    expect(
      preparedStatementsMax({ DATABASE_PREPARED_STATEMENTS_MAX: '-1' }),
    ).toBe(1_000);
  });
});
