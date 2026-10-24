import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * FND-1b (foundations-plan §10): the tenant table is `businesses` and every
 * tenant column is `business_id`. The old names would only fail at runtime
 * (raw SQL is a string), so this scans `src/`, `test/` and `scripts/` and
 * fails on `restaurant_id` or the `restaurants` table anywhere outside the
 * migrations.
 *
 * The one allowed use is the stored external contract: the billing metadata
 * we send to Dodo and Razorpay (`metadata.restaurant_id`,
 * `notes.restaurant_id`) is echoed back on webhooks for live subscriptions
 * and keeps its key. Those lines live only in the billing files below and
 * must read as metadata, never as SQL.
 */
const API = join(__dirname, '..', '..', '..');
const ROOTS = ['src', 'test', 'scripts'];

const METADATA_FILES = [
  'src/modules/subscription/',
  'scripts/migrate-business-billing.ts',
];
/** A metadata key/read, a comment, or a test name about the metadata key. */
const METADATA_LINE =
  /(notes|metadata|meta)\??\.restaurant_id|^\s*restaurant_id: |^\s*(\*|\/\/)|\/restaurant_id\/|metadata: \{ restaurant_id|notes: \{ restaurant_id|metadata\.restaurant_id/;

/** This spec, and the helper that reads pre-FND-1b migrations as renamed. */
const SELF_AND_HISTORY = [
  'src/lib/db/business-column-names.spec.ts',
  'test/helpers/fnd1b-history.ts',
];

const OLD_TABLE =
  /"restaurants"|\b(?:FROM|JOIN|UPDATE|INTO|TABLE)\s+restaurants\b/i;

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') walk(p, out);
    } else if (/\.(ts|mjs|js|sql)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of walk(join(API, root), [])) {
      const rel = relative(API, file).split(sep).join('/');
      if (SELF_AND_HISTORY.includes(rel)) continue;
      const metadataFile = METADATA_FILES.some((m) => rel.startsWith(m));
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (OLD_TABLE.test(line) && !/^\s*(\*|\/\/)/.test(line)) {
            found.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
          if (!line.includes('restaurant_id')) return;
          if (metadataFile && METADATA_LINE.test(line)) return;
          found.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
  }
  return found;
}

describe('FND-1b: tables use business_id / businesses', () => {
  it('no restaurant_id or restaurants table outside migrations and billing metadata', () => {
    expect(offenders()).toEqual([]);
  });

  it('the patterns catch the old names', () => {
    expect(OLD_TABLE.test('SELECT id FROM "restaurants" WHERE id = $1')).toBe(
      true,
    );
    expect(OLD_TABLE.test('JOIN restaurants r ON r.id = o.business_id')).toBe(
      true,
    );
    expect(
      OLD_TABLE.test('const restaurants = await prisma.business.findMany()'),
    ).toBe(false);
    expect(METADATA_LINE.test('WHERE restaurant_id = ${id}')).toBe(false);
    expect(
      METADATA_LINE.test('    if (sub.notes.restaurant_id !== businessId) {'),
    ).toBe(true);
  });
});
