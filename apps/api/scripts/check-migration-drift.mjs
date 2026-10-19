#!/usr/bin/env node
// Fails when the database the Prisma CLI points at (DIRECT_DATABASE_URL, else
// DATABASE_URL; see prisma7.config.ts) does not match prisma/schema.prisma.
//
// CI runs it right after `prisma migrate deploy` on an empty database, so it
// proves the migration history builds the schema the client is generated
// from. Differences the migrations create on purpose (constraints Prisma can't
// express) are listed in prisma/schema-drift-allowlist.sql; anything else, or
// an allowlisted statement that no longer appears, is a failure.
//
// Usage (from apps/api): DATABASE_URL=… node scripts/check-migration-drift.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

/** SQL text -> normalised statements (comments and blank lines dropped). */
function statements(sql) {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const diff = execFileSync(
  'pnpm',
  [
    'exec',
    'prisma7',
    'migrate',
    'diff',
    '--from-config-datasource',
    '--to-schema',
    'prisma/schema.prisma',
    '--script',
  ],
  { cwd: apiDir, encoding: 'utf8', shell: process.platform === 'win32' },
);

const actual = statements(diff);
const allowed = statements(
  readFileSync(join(apiDir, 'prisma/schema-drift-allowlist.sql'), 'utf8'),
);

const unexpected = actual.filter((s) => !allowed.includes(s));
const stale = allowed.filter((s) => !actual.includes(s));

if (unexpected.length === 0 && stale.length === 0) {
  console.log(
    `Migrations match schema.prisma (${allowed.length} allowlisted DB-only objects).`,
  );
  process.exit(0);
}

if (unexpected.length > 0) {
  console.error(
    'The migrated database differs from prisma/schema.prisma. A schema change is\n' +
      'missing its migration (or a migration does something the schema does not\n' +
      'describe). `prisma migrate diff` wants to run:\n',
  );
  for (const s of unexpected) console.error(`  ${s};`);
}
if (stale.length > 0) {
  console.error(
    '\nThese prisma/schema-drift-allowlist.sql entries no longer appear; remove them:\n',
  );
  for (const s of stale) console.error(`  ${s};`);
}
process.exit(1);
