/**
 * Catalog parity, rows only (CAT-7a; foundations plan §3.8). The JSON copy
 * is retired, so per business this checks the rows against themselves
 * through every path that reads them, under the documented normaliser
 * (`src/modules/catalog/catalog-normalise.ts`):
 *
 * - `readMenu` (the one-statement `GET …/menu`) equals the effective
 *   catalog loaded table by table (own ∪ brand, overrides applied);
 * - the stored price book of the head's revision (`menu_revisions`) equals
 *   `priceBookOf` of what the rows serve (what orders are priced from);
 * - `priceSubmittedLines` over each cart's pricing menu
 *   (`readPricingMenu`) equals pricing over the full menu, for carts
 *   covering every item, option and attached group, plus per-item tax;
 * - the FND-0a cart corpus (`packages/domain/test/fixtures/hub-runtime-parity.json`)
 *   through explode/assemble;
 * - CAT-5, the guest side (`customer-order/guest-catalog-parity.ts`): the
 *   online, QR and dish-page projections, guest cart pricing and the item
 *   lookups read the same through their narrowed statements as through the
 *   full menu.
 *
 *   pnpm --filter api catalog:parity --db pos_test [--business=<id>,…] [--json]
 *
 * Read-only (one REPEATABLE READ, READ ONLY snapshot per business). Exits
 * non-zero on any mismatch. Prints ids, counts and the differing paths
 * (values truncated) per business.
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
    `guest array order drift (informational; both sides are rows, expected 0): ${drift.length} businesses, ${drift.reduce((n, p) => n + p.orderDrift.dishes, 0)} dish pages`,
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
  console.log(`catalog-parity (rows only, CAT-7a) on ${database}`);
  console.log(`businesses checked: ${r.businesses}`);
  console.log(`mismatched: ${r.mismatched}`);
  console.log(`empty catalogs (a head, no catalog yet): ${r.empty}`);
  console.log(
    `read menu byte-exact with the independent load (versions aside): ${r.exact}`,
  );
  console.log(
    `stored price books checked: ${r.priceBooks.checked} (not kept / never written: ${r.priceBooks.missing})`,
  );
  console.log(`pricing-menu checks: ${r.pricingChecks}`);
  console.log(
    `corpus: ${r.corpus.cases} cases, ${r.corpus.checks} checks, ${r.corpus.mismatches} mismatches`,
  );
  for (const d of r.corpus.details) console.log(`  ${d}`);
  const bad = r.perBusiness.filter((p) => !p.ok);
  if (bad.length) console.log('per business:');
  for (const p of bad) {
    console.log(
      `  ${p.businessId}: read menu ${p.menuDiffs.length}, price book ${p.priceBookDiffs?.length ?? '-'}, pricing menu ${p.pricing.mismatches.length}, tax ${p.tax.mismatches.length}`,
    );
    for (const d of [...p.menuDiffs, ...(p.priceBookDiffs ?? [])].slice(
      0,
      10,
    )) {
      console.log(`    ${d.path}: ${short(d.left)} → ${short(d.right)}`);
    }
    for (const t of p.tax.mismatches.slice(0, 3)) console.log(`    tax ${t}`);
    for (const m of p.pricing.mismatches.slice(0, 3)) {
      console.log(
        `    pricing ${m.lines[0]?.menuItemId}${m.allowUnavailable ? ' (allowUnavailable)' : ''}: ${short(m.left)} → ${short(m.right)}`,
      );
    }
  }
  const ok = r.mismatched === 0 && r.corpus.mismatches === 0;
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
    for (const { businessId } of report.perBusiness) {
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
