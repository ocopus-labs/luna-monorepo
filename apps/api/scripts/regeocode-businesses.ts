/**
 * MAP-3 (maps-plan §5): find businesses and outlets (each outlet is its own
 * `businesses` row) whose map pin is missing or clearly wrong, and,
 * only when asked, re-pin them from their typed address.
 *
 * Verdicts (`checkBusinessPin` in @ocopus/domain, worst first): `missing`,
 * `default` (the old picker start or an "India" centroid), `outside_india`,
 * `pincode_mismatch` (outside the states of its PIN's postal circle),
 * `shared` (3+ businesses on the same pin), `coarse` (two decimals or
 * fewer), `ok`.
 *
 * **Dry run (default)**: read-only. Writes `regeocode-<db>-<ts>.csv` and
 * `.md` to `--out` (default `./regeocode-report`). The report has slug,
 * status, type, outlet, verdict, source, city, state, PIN and the pin:
 * never a name, phone, email, owner or street line.
 *
 * **--apply** (needs `MAPBOX_SECRET_TOKEN`, an `sk.` token on an account
 * with a card on file, and `--i-have-a-backup`): the rows whose `apply`
 * column says `yes` (active, Indian, a city or PIN to go on, and not a
 * `shared`/`coarse` pin a person set: see `applyVerdict`) are
 * forward-geocoded with Mapbox **permanent** geocoding (temporary results
 * may not be stored). Mapbox gets the address text only. A result is kept
 * only if it is street/address/area precise, not low confidence, and
 * inside its PIN's states; then `address.coordinates` is set,
 * `location_source = 'geocoded'`, the identity version bumped, and only if
 * the row is unchanged since this run read it. Writes
 * `regeocode-<db>-<ts>-applied.csv`.
 * Owners still see and can move the pin in Settings › General.
 *
 *   # dry run (any database; read-only)
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/regeocode-businesses.ts --out /path/to/reports
 *
 *   # apply (after pg_dump; the user decides when)
 *   MAPBOX_SECRET_TOKEN=sk.… … scripts/regeocode-businesses.ts \
 *     --apply --i-have-a-backup --out /path/to/reports [--limit 50]
 */
import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  classifyPins,
  findingsCsv,
  findingsMarkdown,
  geocodeQuery,
  verdictCounts,
  type PinFinding,
  type PinRow,
} from '../src/lib/geo/business-pin-report';
import {
  geocodePermanent,
  secretToken,
  type Fetcher,
} from '../src/lib/geo/mapbox-permanent-geocode';

interface Options {
  apply: boolean;
  backup: boolean;
  out: string;
  limit: number;
}

function options(argv: readonly string[]): Options {
  const at = (flag: string) => argv.indexOf(flag);
  const value = (flag: string) =>
    at(flag) >= 0 ? argv[at(flag) + 1] : undefined;
  const limit = Number(value('--limit') ?? Infinity);
  return {
    apply: argv.includes('--apply'),
    backup: argv.includes('--i-have-a-backup'),
    out: resolve(value('--out') ?? 'regeocode-report'),
    limit: Number.isFinite(limit) && limit > 0 ? limit : Infinity,
  };
}

/** The database name only (never the URL: it holds the password). */
function databaseName(url: string | undefined): string {
  try {
    return new URL(url ?? '').pathname.replace(/^\//, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

async function readRows(prisma: PrismaClient): Promise<PinRow[]> {
  return prisma.$queryRaw<PinRow[]>`
    SELECT id, slug, status, type, franchise_id AS "franchiseId", address,
           location_source AS "locationSource", updated_at AS "updatedAt"
    FROM businesses
    ORDER BY slug`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Applied {
  slug: string;
  verdict: string;
  result: string;
  lat: number | null;
  lng: number | null;
  kind: string;
}

async function applyOne(
  prisma: PrismaClient,
  fetcher: Fetcher,
  token: string,
  f: PinFinding,
): Promise<Applied> {
  const base = {
    slug: f.slug,
    verdict: f.verdict,
    lat: null,
    lng: null,
    kind: '',
  };
  const query = geocodeQuery(f);
  if (!query) return { ...base, result: 'no_address' };
  const outcome = await geocodePermanent(fetcher, token, {
    query,
    pincode: f.pincode,
  });
  if ('reason' in outcome) return { ...base, result: outcome.reason };
  const { lat, lng, kind } = outcome.hit;
  // Only if nobody touched the row since this run read it (a pin or street
  // edited meanwhile is left alone). The identity version is bumped, so a
  // Settings form still open with the old pin gets SETTINGS_CONFLICT
  // instead of saving over the new one.
  const changed = await prisma.$executeRaw`
    UPDATE businesses
    SET address = jsonb_set(address::jsonb, '{coordinates}',
                            jsonb_build_object('lat', ${lat}::float8, 'lng', ${lng}::float8)),
        location_source = 'geocoded',
        location_accuracy_m = NULL,
        settings = settings::jsonb || jsonb_build_object('versions',
          COALESCE(settings::jsonb -> 'versions', '{}'::jsonb)
            || jsonb_build_object('identity',
                 COALESCE((settings::jsonb -> 'versions' ->> 'identity')::int, 0) + 1)),
        updated_at = now()
    WHERE id = ${f.id} AND status = 'active' AND updated_at = ${f.updatedAt}`;
  return {
    ...base,
    lat,
    lng,
    kind,
    result: changed === 1 ? 'pinned' : 'moved_meanwhile',
  };
}

function appliedCsv(rows: readonly Applied[]): string {
  const head = 'slug,verdict,result,kind,lat,lng';
  return `${[head, ...rows.map((r) => [r.slug, r.verdict, r.result, r.kind, r.lat ?? '', r.lng ?? ''].join(','))].join('\n')}\n`;
}

async function applyAll(
  prisma: PrismaClient,
  token: string,
  todo: readonly PinFinding[],
): Promise<Applied[]> {
  const fetcher = fetch as unknown as Fetcher;
  const done: Applied[] = [];
  for (const f of todo) {
    done.push(await applyOne(prisma, fetcher, token, f));
    await sleep(120); // well under Mapbox's 1,000 requests a minute
  }
  return done;
}

async function main() {
  const opts = options(process.argv.slice(2));
  const token = secretToken(process.env.MAPBOX_SECRET_TOKEN);
  const canApply = !!token && opts.backup;
  if (opts.apply && !canApply) {
    console.error(
      '--apply needs MAPBOX_SECRET_TOKEN (an sk. token) and --i-have-a-backup. Nothing changed.',
    );
    process.exitCode = 2;
    return;
  }
  const database = databaseName(process.env.DATABASE_URL);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const findings = classifyPins(await readRows(prisma));
    const at = new Date().toISOString();
    const stamp = at.replace(/[-:]/g, '').slice(0, 13);
    mkdirSync(opts.out, { recursive: true });
    const base = join(opts.out, `regeocode-${database}-${stamp}`);
    writeFileSync(`${base}.csv`, findingsCsv(findings));
    writeFileSync(`${base}.md`, findingsMarkdown(findings, { database, at }));
    console.log(
      `${database}: ${findings.length} businesses`,
      verdictCounts(findings),
    );
    console.log(`report: ${base}.csv, ${base}.md`);
    if (!opts.apply) {
      console.log('dry run: nothing changed (--apply to re-pin).');
      return;
    }
    const todo = findings.filter((f) => f.apply === 'yes').slice(0, opts.limit);
    const done = await applyAll(prisma, token, todo);
    writeFileSync(`${base}-applied.csv`, appliedCsv(done));
    const pinned = done.filter((d) => d.result === 'pinned').length;
    console.log(
      `applied: ${pinned} of ${todo.length} re-pinned; ${base}-applied.csv`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'regeocode failed');
  process.exitCode = 1;
});
