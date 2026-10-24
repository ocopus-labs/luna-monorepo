/**
 * Data parity fingerprint of a database, for real-data operations that must
 * not change data (FND-1b physical rename; foundations-plan §10, alt plan §3).
 *
 * Per table in `public`: row count, md5 of the primary keys in key order and,
 * for tables under 1M rows, md5 of every row's text (`t::text`, values only,
 * in column order) in key order. The run is one REPEATABLE READ, READ ONLY
 * transaction, so the snapshot is consistent and nothing is written.
 *
 * Names are canonicalised to the post-FND-1b names (`restaurants` →
 * `businesses`), and row text carries values, not column names, so a
 * fingerprint taken before the rename compares equal to one taken after it.
 * `_prisma_migrations` is skipped (the migration row is the intended change).
 *
 * The connection comes from DATABASE_URL only (never an argument) and is
 * never printed. `--db <name>` is required and must equal the database the
 * URL points at, so a fingerprint can't be taken of the wrong database by
 * accident:
 *
 *   pnpm --filter api exec ts-node scripts/db-parity.ts --db pos_test --out before.json
 *   pnpm --filter api exec ts-node scripts/db-parity.ts --compare before.json after.json
 */
import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { Client } from 'pg';

const ROW_HASH_LIMIT = 1_000_000;
const SKIP = new Set(['_prisma_migrations']);
const CANONICAL: Record<string, string> = { restaurants: 'businesses' };

export interface TableParity {
  rows: number;
  pkMd5: string | null;
  rowMd5: string | null;
}
export interface Parity {
  database: string;
  takenAt: string;
  tables: Record<string, TableParity>;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** pg doesn't accept Prisma's `?schema=` parameter; drop the query string. */
function connectionString(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is not set');
  return url.split('?')[0];
}

function databaseOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

export async function takeParity(expectDb: string): Promise<Parity> {
  const url = connectionString();
  if (databaseOf(url) !== expectDb) {
    throw new Error(
      `DATABASE_URL does not point at database "${expectDb}"; refusing`,
    );
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const db = (
      await client.query<{ d: string }>('SELECT current_database() AS d')
    ).rows[0].d;
    if (db !== expectDb) {
      throw new Error(`connected to "${db}", expected "${expectDb}"; refusing`);
    }
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = (
      await client.query<{ name: string; pk: string[] | null }>(`
        SELECT c.relname AS name,
               (SELECT array_agg(a.attname::text ORDER BY k.ord)
                  FROM pg_index i
                  CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                 WHERE i.indrelid = c.oid AND i.indisprimary) AS pk
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        ORDER BY c.relname`)
    ).rows;
    const out: Record<string, TableParity> = {};
    for (const t of tables) {
      if (SKIP.has(t.name)) continue;
      const tbl = ident(t.name);
      const rows = Number(
        (
          await client.query<{ n: string }>(
            `SELECT count(*)::bigint AS n FROM ${tbl}`,
          )
        ).rows[0].n,
      );
      // Key order; a table without a primary key is ordered by its row text.
      const order = t.pk?.length
        ? t.pk.map((c) => `t.${ident(c)}`).join(', ')
        : 't::text';
      const pkText = t.pk?.length
        ? t.pk.map((c) => `t.${ident(c)}::text`).join(` || '|' || `)
        : null;
      const r = (
        await client.query<{ pk: string | null; row: string | null }>(`
          SELECT ${pkText ? `md5(string_agg(${pkText}, ',' ORDER BY ${order}))` : 'NULL'} AS pk,
                 ${rows < ROW_HASH_LIMIT ? `md5(string_agg(t::text, E'\\n' ORDER BY ${order}))` : 'NULL'} AS row
          FROM ${tbl} t`)
      ).rows[0];
      out[CANONICAL[t.name] ?? t.name] = { rows, pkMd5: r.pk, rowMd5: r.row };
    }
    await client.query('COMMIT');
    return { database: db, takenAt: new Date().toISOString(), tables: out };
  } finally {
    await client.end();
  }
}

/** Differences between two fingerprints; empty means identical data. */
export function compareParity(a: Parity, b: Parity): string[] {
  const diffs: string[] = [];
  const names = new Set([...Object.keys(a.tables), ...Object.keys(b.tables)]);
  for (const name of [...names].sort()) {
    const x = a.tables[name];
    const y = b.tables[name];
    if (!x || !y) {
      diffs.push(`${name}: only in ${x ? 'first' : 'second'}`);
      continue;
    }
    for (const k of ['rows', 'pkMd5', 'rowMd5'] as const) {
      if (x[k] !== y[k]) diffs.push(`${name}.${k}: ${x[k]} != ${y[k]}`);
    }
  }
  return diffs;
}

/** One hash over the whole fingerprint (tables in name order), for logs and PR bodies. */
export function digest(p: Parity): string {
  const sorted = Object.keys(p.tables)
    .sort()
    .map((name) => [name, p.tables[name]]);
  return createHash('md5').update(JSON.stringify(sorted)).digest('hex');
}

async function main() {
  const cmp = process.argv.indexOf('--compare');
  if (cmp >= 0) {
    const [fa, fb] = [process.argv[cmp + 1], process.argv[cmp + 2]];
    const a = JSON.parse(readFileSync(fa, 'utf8')) as Parity;
    const b = JSON.parse(readFileSync(fb, 'utf8')) as Parity;
    const diffs = compareParity(a, b);
    console.log(
      `${Object.keys(a.tables).length} vs ${Object.keys(b.tables).length} tables; ` +
        `digest ${digest(a)} vs ${digest(b)}`,
    );
    if (diffs.length) {
      for (const d of diffs) console.log(`  DIFF ${d}`);
      process.exit(1);
    }
    console.log('identical');
    return;
  }
  const db = arg('db');
  if (!db) throw new Error('--db <database name> is required');
  const p = await takeParity(db);
  const rows = Object.values(p.tables).reduce((s, t) => s + t.rows, 0);
  const json = JSON.stringify(p, null, 1);
  const outFile = arg('out');
  if (outFile) writeFileSync(outFile, json);
  else console.log(json);
  console.error(
    `${p.database}: ${Object.keys(p.tables).length} tables, ${rows} rows, digest ${digest(p)}`,
  );
}

if (require.main === module) {
  main().catch((e: unknown) => {
    // Error messages never include the connection string.
    console.error(e instanceof Error ? e.message : 'db-parity failed');
    process.exit(1);
  });
}
