/**
 * Shared by the CAT-2 catalog scripts: the database comes from DATABASE_URL
 * only (never an argument) and is never printed; `--db <name>` is required
 * and must equal the database the URL points at, so a run can't hit the
 * wrong database by accident.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

export class ArgError extends Error {
  override name = 'ArgError';
}

const ID = /^[0-9a-zA-Z_-]{8,64}$/;

export function arg(name: string): string | undefined {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  const next = i >= 0 ? process.argv[i + 1] : undefined;
  return next && !next.startsWith('--') ? next : undefined;
}

export const has = (name: string) => process.argv.includes(`--${name}`);

/** `--business=<id>[,<id>]` → ids (validated), or undefined for all. */
export function businessIds(): string[] | undefined {
  const given = process.argv.some(
    (a) => a === '--business' || a.startsWith('--business='),
  );
  const raw = arg('business');
  if (!given) return undefined;
  // A bare `--business` must never widen a run to every business.
  if (raw === undefined) throw new ArgError('--business needs a value');
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length || list.some((s) => !ID.test(s))) {
    throw new ArgError('--business needs one or more business ids');
  }
  return [...new Set(list)];
}

function databaseOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    throw new ArgError('DATABASE_URL is not a valid URL');
  }
}

/** A client for DATABASE_URL after checking `--db` names its database. */
export function connect(): { prisma: PrismaClient; database: string } {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new ArgError('DATABASE_URL is not set');
  const want = arg('db');
  if (!want) throw new ArgError('--db <database name> is required');
  const database = databaseOf(url);
  if (database !== want) {
    throw new ArgError(
      `--db ${want} does not match the database DATABASE_URL points at; refusing`,
    );
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
  });
  return { prisma, database };
}

/** Print an ArgError's message; anything else only by name (no SQL, no URL). */
export function fail(e: unknown): void {
  if (e instanceof ArgError) console.error(`error: ${e.message}`);
  else console.error(`failed: ${e instanceof Error ? e.name : 'error'}`);
  process.exitCode = 2;
}
