/**
 * CAT-2 (foundations plan §3.8): parity of the catalog rows with the menu
 * blob, per business, under the documented normaliser
 * (`src/modules/catalog/catalog-normalise.ts`):
 *
 * - `assembleMenu(rows, overrides)` equals `GET …/menu` over the JSON;
 * - `priceBookOf(json)` equals `priceBookOf(assembled)`;
 * - `priceSubmittedLines` agrees over carts covering every item, option and
 *   attached group of the menu, and over the FND-0a cart corpus
 *   (`packages/domain/test/fixtures/hub-runtime-parity.json`);
 * - CAT-5, the guest side (`customer-order/guest-catalog-parity.ts`): the
 *   online, QR and dish-page projections, guest cart pricing
 *   (`resolveCartItems` over the cart's pricing menu vs the whole copy) and
 *   the item lookups (search, review names, translations) read the same
 *   from rows as from the compat copy; the FND-0a corpus through the guest
 *   resolver.
 *
 *   pnpm --filter api catalog:parity --db pos_test [--business=<id>,…] [--json]
 *
 * Read-only (one REPEATABLE READ, READ ONLY snapshot per business). Exits
 * non-zero on any mismatch or a business without rows. Prints ids, counts
 * and the differing paths (values truncated) per business.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  runParity,
  type CorpusCase,
  type ParityReport,
} from 'src/modules/catalog';
import {
  guestCorpusParity,
  guestParityOne,
  type GuestParity,
} from 'src/modules/customer-order';
import { businessIds, connect, fail, has } from './catalog-script-db';

interface GuestReport {
  businesses: number;
  mismatched: number;
  dishes: number;
  carts: number;
  corpus: ReturnType<typeof guestCorpusParity>;
  perBusiness: GuestParity[];
}

function printGuest(g: GuestReport) {
  console.log(
    `guest (CAT-5): ${g.mismatched} of ${g.businesses} mismatched, ${g.dishes} dish pages, ${g.carts} guest carts`,
  );
  console.log(
    `guest corpus: ${g.corpus.cases} cases, ${g.corpus.checks} checks, ${g.corpus.mismatches} mismatches`,
  );
  for (const d of g.corpus.details) console.log(`  ${d}`);
  const drift = g.perBusiness.filter(
    (p) => p.orderDrift.online || p.orderDrift.qr || p.orderDrift.dishes,
  );
  console.log(
    `guest array order drift (informational; options of copies not rewritten since CAT-3): ${drift.length} businesses, ${drift.reduce((n, p) => n + p.orderDrift.dishes, 0)} dish pages`,
  );
  for (const p of g.perBusiness.filter((x) => !x.ok)) {
    console.log(
      `  ${p.businessId}: online ${p.online.length}, qr ${p.qr.length}, dishes ${p.dishes.mismatched.length}, carts ${p.carts.mismatches.length}, lookups ${p.lookups.length}`,
    );
    for (const d of [...p.online, ...p.qr, ...p.lookups].slice(0, 6)) {
      console.log(`    ${d.path}: ${short(d.left)} → ${short(d.right)}`);
    }
    for (const m of p.carts.mismatches.slice(0, 3)) {
      console.log(
        `    cart ${m.lines[0]?.menuItemId}: ${short(m.left)} → ${short(m.right)}`,
      );
    }
    if (p.dishes.mismatched.length)
      console.log(`    dishes: ${p.dishes.mismatched.slice(0, 5).join(', ')}`);
  }
}

const CORPUS = resolve(
  __dirname,
  '../../../packages/domain/test/fixtures/hub-runtime-parity.json',
);

function loadCorpus(): { menus: Record<string, unknown>; cases: CorpusCase[] } {
  const raw = JSON.parse(readFileSync(CORPUS, 'utf8')) as {
    pricingParity: { menus: Record<string, unknown>; cases: CorpusCase[] };
  };
  return raw.pricingParity;
}

const short = (v: unknown) => {
  const s = JSON.stringify(v);
  return s === undefined
    ? 'absent'
    : s.length > 80
      ? `${s.slice(0, 77)}...`
      : s;
};

function print(r: ParityReport, database: string) {
  console.log(`catalog-parity on ${database}`);
  console.log(`businesses checked: ${r.businesses}`);
  console.log(`mismatched: ${r.mismatched}`);
  console.log(`without rows: ${r.missing}`);
  console.log(`stale rows (rows_revision behind revision): ${r.stale}`);
  console.log(`pricing checks: ${r.pricingChecks}`);
  console.log(
    `read path (CAT-4): ${r.reader.mismatched} mismatched, ${r.reader.exact} byte-exact with the compat copy, ${r.reader.pricingChecks} pricing-menu checks`,
  );
  console.log(
    `corpus: ${r.corpus.cases} cases, ${r.corpus.checks} checks, ${r.corpus.mismatches} mismatches`,
  );
  for (const d of r.corpus.details) console.log(`  ${d}`);
  console.log(
    `raw array order drift (informational; clients sort by sortOrder): items ${r.orderDrift.items}, categories ${r.orderDrift.categories}`,
  );
  const bad = r.perBusiness.filter((p) => !p.ok);
  if (bad.length) console.log('per business:');
  for (const p of bad) {
    if (p.missing) {
      console.log(`  ${p.businessId}: no catalog rows`);
      continue;
    }
    console.log(
      `  ${p.businessId}: menu ${p.menuDiffs.length}, price book ${p.priceBookDiffs.length}, pricing ${p.pricing.mismatches.length}, tax ${p.tax.mismatches.length}, read menu ${p.reader?.menuDiffs.length ?? 0}, pricing menu ${p.reader?.pricing.mismatches.length ?? 0}${p.stale ? ' (stale)' : ''}`,
    );
    for (const d of (p.reader?.menuDiffs ?? []).slice(0, 5)) {
      console.log(`    read ${d.path}: ${short(d.left)} → ${short(d.right)}`);
    }
    for (const m of (p.reader?.pricing.mismatches ?? []).slice(0, 3)) {
      console.log(
        `    pricing menu ${m.lines[0]?.menuItemId}: ${short(m.left)} → ${short(m.right)}`,
      );
    }
    for (const d of [...p.menuDiffs, ...p.priceBookDiffs].slice(0, 10)) {
      console.log(`    ${d.path}: ${short(d.left)} → ${short(d.right)}`);
    }
    for (const t of p.tax.mismatches.slice(0, 3)) console.log(`    tax ${t}`);
    for (const m of p.pricing.mismatches.slice(0, 3)) {
      console.log(
        `    pricing ${m.lines[0]?.menuItemId}${m.allowUnavailable ? ' (allowUnavailable)' : ''}: ${short(m.left)} → ${short(m.right)}`,
      );
    }
  }
  const ok = r.mismatched === 0 && r.missing === 0 && r.corpus.mismatches === 0;
  console.log(ok ? 'PARITY OK' : 'PARITY FAILED');
}

async function main() {
  const only = businessIds();
  const { prisma, database } = connect();
  try {
    const corpus = loadCorpus();
    const report = await runParity(prisma, { only, corpus });
    const guest: GuestReport = {
      businesses: 0,
      mismatched: 0,
      dishes: 0,
      carts: 0,
      corpus: guestCorpusParity(corpus),
      perBusiness: [],
    };
    for (const { businessId, missing } of report.perBusiness) {
      if (missing) continue;
      // One REPEATABLE READ snapshot per business, as the core parity.
      const g = await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
          return guestParityOne(tx, businessId);
        },
        { timeout: 300_000 },
      );
      guest.businesses++;
      guest.dishes += g.dishes.checked;
      guest.carts += g.carts.checked;
      if (!g.ok) guest.mismatched++;
      guest.perBusiness.push(g);
    }
    if (has('json')) console.log(JSON.stringify({ ...report, guest }, null, 2));
    else {
      print(report, database);
      printGuest(guest);
      const guestOk = guest.mismatched === 0 && guest.corpus.mismatches === 0;
      console.log(guestOk ? 'GUEST PARITY OK' : 'GUEST PARITY FAILED');
    }
    if (
      report.mismatched ||
      report.missing ||
      report.corpus.mismatches ||
      guest.mismatched ||
      guest.corpus.mismatches
    )
      process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(fail);
