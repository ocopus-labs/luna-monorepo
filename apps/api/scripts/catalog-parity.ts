/**
 * CAT-2 (foundations plan §3.8): parity of the catalog rows with the menu
 * blob, per business, under the documented normaliser
 * (`src/modules/catalog/catalog-normalise.ts`):
 *
 * - `assembleMenu(rows, overrides)` equals `GET …/menu` over the JSON;
 * - `priceBookOf(json)` equals `priceBookOf(assembled)`;
 * - `priceSubmittedLines` agrees over carts covering every item, option and
 *   attached group of the menu, and over the FND-0a cart corpus
 *   (`packages/domain/test/fixtures/hub-runtime-parity.json`).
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
import { businessIds, connect, fail, has } from './catalog-script-db';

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
    const report = await runParity(prisma, { only, corpus: loadCorpus() });
    if (has('json')) console.log(JSON.stringify(report, null, 2));
    else print(report, database);
    if (report.mismatched || report.missing || report.corpus.mismatches)
      process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(fail);
