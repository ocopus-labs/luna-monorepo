import { AsyncLocalStorage } from 'async_hooks';
import { Client } from 'pg';

/**
 * Query counter for jest e2e runs (FND-0a), the in-test twin of
 * `test/load/qcount.cjs`: it wraps `pg.Client.prototype.query` (the same `pg`
 * the PrismaService pool and its driver adapter use) and attributes every
 * statement to the AsyncLocalStorage scope that issued it. `BEGIN`/`COMMIT`
 * count, as they do in the load runs (docs/benchmarks/2026-10-18-fewer-
 * queries.md: "POST orders … 12" includes both).
 *
 * Statements issued after `fn` settles (post-commit listeners, timers) are
 * not counted, like qcount's "late" bucket. Statements outside any scope
 * (other tests, the pool probe) are ignored.
 */

interface Scope {
  count: number;
  statements: string[];
  done: boolean;
}

const als = new AsyncLocalStorage<Scope>();
let installed = false;

function install(): void {
  if (installed) return;
  installed = true;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = Client.prototype.query;
  const patched = function (this: Client, ...args: unknown[]): unknown {
    const scope = als.getStore();
    if (scope && !scope.done) {
      scope.count++;
      const first = args[0] as string | { text?: string } | undefined;
      const text = typeof first === 'string' ? first : first?.text;
      scope.statements.push(String(text).replace(/\s+/g, ' ').slice(0, 200));
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
  Client.prototype.query = patched as typeof Client.prototype.query;
}

export interface CountedQueries<T> {
  result: T;
  /** Statements the call issued while it ran. */
  count: number;
  /** Their SQL text (first 200 chars), in order: for failure messages. */
  statements: string[];
}

/** Run `fn` and count the pg statements it issues. */
export async function countQueries<T>(
  fn: () => Promise<T>,
): Promise<CountedQueries<T>> {
  install();
  const scope: Scope = { count: 0, statements: [], done: false };
  try {
    const result = await als.run(scope, fn);
    return { result, count: scope.count, statements: [...scope.statements] };
  } finally {
    scope.done = true;
  }
}

/** A readable list of the statements, for an assertion message. */
export function describeStatements(statements: readonly string[]): string {
  return statements.map((s, i) => `  ${i + 1}. ${s}`).join('\n');
}
