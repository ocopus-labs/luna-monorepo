import { createHash } from 'crypto';

/**
 * Names for server-side prepared statements (perf PR 3, perf-plan 1.4.5).
 *
 * `@prisma/adapter-pg` sends every query unnamed unless it is given a
 * `statementNameGenerator`: Postgres then parses and plans each statement
 * from scratch. With a name, node-postgres parses a statement once per
 * connection and afterwards only binds and executes it, and Postgres can
 * reuse the plan. Behind PgBouncer >= 1.21 (`max_prepared_statements`) the
 * pooler keeps track of each client's names and prepares them on whichever
 * server connection runs the query.
 *
 * The name is a hash of the SQL text, so one statement has one name in
 * every process and on every connection, and two different texts never
 * share a name (node-postgres refuses to reuse a name for different text).
 *
 * Left unnamed, on purpose:
 * - transaction control and session commands (`BEGIN`, `COMMIT`, `ROLLBACK`,
 *   `SAVEPOINT …`, `SET TRANSACTION …`): nothing to plan, and naming them
 *   would only fill the per-connection statement caches;
 * - very long texts (over `maxSqlLength` characters): typically generated
 *   `IN (…)` lists or bulk inserts whose text changes with the row count;
 * - every new text once `maxStatements` distinct texts have been named in
 *   this process. Hot statements are seen in the first minutes; the cap
 *   keeps node-postgres's per-connection cache (one entry per name, never
 *   evicted until the connection closes) bounded when something generates
 *   many one-off texts.
 */

export interface StatementNameQuery {
  sql: string;
}

export interface StatementNameGeneratorOptions {
  /** Distinct texts named per process at most. Default 1,000. */
  maxStatements?: number;
  /** Texts longer than this stay unnamed. Default 16,384 characters. */
  maxSqlLength?: number;
}

export type StatementNameGenerator = ((
  query: StatementNameQuery,
) => string | undefined) & {
  /** Distinct texts named so far (for the boot log and tests). */
  readonly size: number;
};

/** Only data statements are worth preparing. */
const PREPARABLE =
  /^\s*(?:\(\s*)*(?:select|insert|update|delete|with|values)\b/i;

export const STATEMENT_NAME_PREFIX = 'luna_';

export function statementName(sql: string): string {
  // 20 bytes of SHA-1 -> 27 base64url chars; with the prefix well inside
  // Postgres's 63-byte identifier limit.
  return (
    STATEMENT_NAME_PREFIX + createHash('sha1').update(sql).digest('base64url')
  );
}

export function createStatementNameGenerator(
  options: StatementNameGeneratorOptions = {},
): StatementNameGenerator {
  const maxStatements = options.maxStatements ?? 1_000;
  const maxSqlLength = options.maxSqlLength ?? 16_384;
  const names = new Map<string, string>();

  const generate = (query: StatementNameQuery): string | undefined => {
    const sql = query.sql;
    const known = names.get(sql);
    if (known !== undefined) return known;
    if (names.size >= maxStatements) return undefined;
    if (sql.length > maxSqlLength || !PREPARABLE.test(sql)) return undefined;
    const name = statementName(sql);
    names.set(sql, name);
    return name;
  };

  Object.defineProperty(generate, 'size', { get: () => names.size });
  return generate as StatementNameGenerator;
}

/** `DATABASE_PREPARED_STATEMENTS_MAX` (default 1,000). */
export function preparedStatementsMax(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const n = Number(env.DATABASE_PREPARED_STATEMENTS_MAX);
  return Number.isInteger(n) && n > 0 ? n : 1_000;
}
