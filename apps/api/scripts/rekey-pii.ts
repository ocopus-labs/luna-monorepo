/**
 * Compliance PR-2: re-encrypt every field-encrypted value that is not sealed
 * with the current FIELD_ENCRYPTION_KEY (legacy un-prefixed envelopes and
 * older kids), and rewrite blind indexes not in the current
 * BLIND_INDEX_KEY_VERSION's format. The runbook is
 * docs/compliance/key-rotation.md.
 *
 * The old key must still be listed in FIELD_ENCRYPTION_KEYS (and, for a
 * blind-index rotation, the old index key in BLIND_INDEX_KEY_PREVIOUS) while
 * this runs. Idempotent and resumable (same engine and guarantees as the
 * guest-copy backfill). Prints counts and key ids only, never a key or value.
 *
 *   pnpm --filter api pii:rekey [--dry-run] [--batch 200] [--table customers]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { REKEY_TABLES, rekeyPii } from 'src/lib/crypto/pii-maintenance';
import { assertPiiKeysConsistent } from 'src/lib/crypto/pii-keys';
import { keyringIds } from 'src/lib/crypto/field-encryption';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  assertPiiKeysConsistent();
  const dryRun = process.argv.includes('--dry-run');
  const batch = Math.max(1, Number(arg('batch') ?? 200));
  const table = arg('table');
  if (table && !REKEY_TABLES.includes(table)) {
    throw new Error(`--table must be one of ${REKEY_TABLES.join(', ')}`);
  }
  const [current, ...previous] = keyringIds();
  console.log(
    `rekey-pii: current key ${current}; also accepted: ${previous.join(', ') || 'none'}; ` +
      `blind index v${process.env.BLIND_INDEX_KEY_VERSION ?? '1'}${dryRun ? ' (dry run)' : ''}`,
  );
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const reports = await rekeyPii(prisma, {
      batch,
      dryRun,
      tables: table ? [table] : undefined,
    });
    for (const r of reports) {
      console.log(
        `${r.table}: scanned ${r.scanned}, ${dryRun ? 'would rekey' : 'rekeyed'} ${r.updated}, raced ${r.raced}, failed ${r.failed}`,
      );
    }
    if (reports.some((r) => r.failed > 0 || r.raced > 0)) {
      console.log('Some rows were skipped; run it again.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'rekey failed');
  process.exit(1);
});
