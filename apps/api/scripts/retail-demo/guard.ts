/**
 * Which database a seed may write to. Never prints a URL or a secret.
 *
 * - The RX-15 Trendz demo: `pos_test` only (`assertDemoDatabase`).
 * - The brand seed: `pos_test` by default; the user's dev database `pos`
 *   only with BOTH `--target=pos` and `--i-have-a-backup`, and only when
 *   DATABASE_URL really names a database called `pos` (`assertBrandTarget`).
 *   Anything else is refused.
 */

/** The database a URL names (`postgres://…/<db>?…`). */
export function databaseName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    return null;
  }
}

/** Throws unless DATABASE_URL names exactly `pos_test`. Never prints the URL. */
export function assertDemoDatabase(url = process.env.DATABASE_URL): void {
  const direct = process.env.DIRECT_DATABASE_URL;
  if (direct && databaseName(direct) !== 'pos_test') {
    throw new Error(
      'seed-retail-demo: DIRECT_DATABASE_URL is set to another database; unset it.',
    );
  }
  const db = databaseName(url);
  if (db === 'pos') {
    throw new Error('seed-retail-demo refuses the dev database `pos`.');
  }
  if (db !== 'pos_test') {
    throw new Error(
      `seed-retail-demo runs only against a database named pos_test (got ${db === null ? 'no valid DATABASE_URL' : 'another database'}).`,
    );
  }
}

export type BrandTarget = 'pos_test' | 'pos';

export interface BrandTargetInput {
  /** `--target=<db>` (default `pos_test`). */
  target?: string;
  /** `--i-have-a-backup`. */
  backup?: boolean;
  url?: string;
  directUrl?: string;
}

const dbLabel = (db: string | null) =>
  db === null ? 'no valid database' : 'another database';

function assertKnownTarget(target: string): asserts target is BrandTarget {
  if (target !== 'pos_test' && target !== 'pos') {
    throw new Error(
      `seed-brand: --target must be pos_test (default) or pos, not "${target.slice(0, 20)}".`,
    );
  }
}

function assertSameDatabase(db: string | null, directUrl?: string): void {
  if (directUrl && databaseName(directUrl) !== db) {
    throw new Error(
      'seed-brand: DIRECT_DATABASE_URL names another database than DATABASE_URL; unset it.',
    );
  }
}

function assertPosTest(db: string | null): void {
  if (db === 'pos') {
    throw new Error(
      'seed-brand refuses the dev database `pos` unless you pass --target=pos and --i-have-a-backup.',
    );
  }
  if (db !== 'pos_test') {
    throw new Error(
      `seed-brand: DATABASE_URL must name pos_test (got ${dbLabel(db)}).`,
    );
  }
}

function assertPos(db: string | null, backup: boolean): void {
  if (!backup) {
    throw new Error(
      'seed-brand: --target=pos also needs --i-have-a-backup (take a pg_dump of pos first).',
    );
  }
  if (db !== 'pos') {
    throw new Error(
      `seed-brand: --target=pos but DATABASE_URL names ${dbLabel(db)}; point it at pos.`,
    );
  }
}

/**
 * The brand seed's target, checked: returns `pos_test` or `pos`, or throws
 * a message that names what is missing (never the URL).
 */
export function assertBrandTarget(input: BrandTargetInput): BrandTarget {
  const target = (input.target ?? 'pos_test').trim();
  assertKnownTarget(target);
  const db = databaseName(input.url);
  assertSameDatabase(db, input.directUrl);
  if (target === 'pos_test') assertPosTest(db);
  else assertPos(db, !!input.backup);
  return target;
}

/** The brand target from argv and the environment. */
export function brandTargetFromProcess(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): BrandTarget {
  const raw = argv.find((a) => a.startsWith('--target='));
  return assertBrandTarget({
    target: raw ? raw.slice('--target='.length) : undefined,
    backup: argv.includes('--i-have-a-backup'),
    url: env.DATABASE_URL,
    directUrl: env.DIRECT_DATABASE_URL,
  });
}
