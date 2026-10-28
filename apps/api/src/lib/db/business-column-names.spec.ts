import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * FND-1b (foundations-plan §10): the tenant table is `businesses` and every
 * tenant column is `business_id`. The old names would only fail at runtime
 * (raw SQL is a string), so this scans the API's `src/`, `test/`,
 * `scripts/` and `prisma/scripts/`, plus the web and desktop test suites
 * that query the database directly, and fails on `restaurant_id` or the
 * `restaurants` table anywhere outside the migrations.
 *
 * The one allowed use is the stored external contract: the billing metadata
 * we send to Dodo and Razorpay (`metadata.restaurant_id`,
 * `notes.restaurant_id`) is echoed back on webhooks for live subscriptions
 * and keeps its key. Those lines live only in the billing files below and
 * must read as metadata, never as SQL.
 */
const API = join(__dirname, '..', '..', '..');
const ROOTS = [
  'src',
  'test',
  'scripts',
  'prisma/scripts',
  '../web/tests',
  '../web/e2e',
  '../desktop/test',
];

const METADATA_FILES = [
  'src/modules/subscription/',
  'scripts/migrate-business-billing.ts',
];
/** A metadata read, an inline metadata object, a comment, or a test name/regex about the key. */
const METADATA_LINE =
  /(notes|metadata|meta)\??\.restaurant_id|^\s*(\*|\/\/)|\/restaurant_id\/|(metadata|notes): \{ restaurant_id/;
/** `restaurant_id: …` as an object key: only directly inside a metadata/notes object. */
const METADATA_KEY = /^\s*restaurant_id: /;
const METADATA_OPENER = /\b(metadata|notes|updateMetadata)\b/i;

/**
 * This spec, the helper that reads pre-FND-1b migrations as renamed, and the
 * order-create clash mapper (CH-6b), which reads a not-yet-renamed database's
 * `…_restaurant_id_…` index names as the renamed ones.
 */
const SELF_AND_HISTORY = [
  'src/lib/db/business-column-names.spec.ts',
  'test/helpers/fnd1b-history.ts',
  'src/modules/order/create/create-clash.ts',
  'src/modules/order/create/create-ch6b.spec.ts',
];

const OLD_TABLE =
  /"restaurants"|\b(?:FROM|JOIN|UPDATE|INTO|TABLE)\s+restaurants\b|\brestaurants\."?[a-z_]+"?\s*(?:=|<|>|\bIS\b|\bIN\b|,|\))/i;
/** The same table reference split over two lines (`FROM\n  restaurants r`). */
const OLD_TABLE_SPLIT = /\b(?:FROM|JOIN|UPDATE|INTO)\s*\n\s*"?restaurants\b/gi;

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
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(OLD_TABLE_SPLIT)) {
        found.push(`${rel}: split table reference ${JSON.stringify(m[0])}`);
      }
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (OLD_TABLE.test(line) && !/^\s*(\*|\/\/)/.test(line)) {
          found.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
        if (!line.includes('restaurant_id')) return;
        if (metadataFile && METADATA_LINE.test(line)) return;
        // `restaurant_id: …` only directly inside a metadata/notes object,
        // never as a key of a raw-SQL row type.
        const opener = lines.slice(Math.max(0, i - 3), i);
        if (
          metadataFile &&
          METADATA_KEY.test(line) &&
          opener.some((l) => METADATA_OPENER.test(l))
        ) {
          return;
        }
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
    expect(OLD_TABLE.test('WHERE restaurants.status = $1')).toBe(true);
    expect(
      'SELECT 1\n  FROM\n    restaurants r'.match(OLD_TABLE_SPLIT),
    ).not.toBeNull();
    expect(METADATA_KEY.test('  restaurant_id: string;')).toBe(true);
    expect(METADATA_OPENER.test('$queryRaw<{')).toBe(false);
    expect(
      METADATA_LINE.test('    if (sub.notes.restaurant_id !== businessId) {'),
    ).toBe(true);
  });
});
