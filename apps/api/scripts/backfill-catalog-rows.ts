/**
 * CAT-2 (foundations plan §3.8): explode every business's menu blob
 * (`menu_items.categories`) into the relational catalog rows.
 *
 *   pnpm --filter api catalog:backfill --db pos_test               # dry run (default)
 *   pnpm --filter api catalog:backfill --db pos_test --apply
 *   pnpm --filter api catalog:backfill --db pos_test --apply --business=<id>[,<id>]
 *   pnpm --filter api catalog:backfill --db pos_test --purge --confirm-purge --all  # rollback (or --business=…)
 *
 * Dry run (default): one read-only transaction per business, writes nothing,
 * prints the gate report G1–G7 and the row counts per business.
 *
 * `--apply`: per business, one transaction behind the head-row lock: creates
 * the business's catalog (one per business, business-owned; no brand
 * catalogs), replaces its rows, archives leftovers in
 * `catalog_backfill_leftovers`, sets `menu_items.catalog_id` and
 * `rows_revision = revision`, then reads the rows back and compares them
 * with what was exploded (rollback on any difference). Idempotent: a
 * business whose rows already reflect its revision is skipped (`--force`
 * rewrites it). A business with duplicate option ids (G2) is `blocked`.
 *
 * `--purge --confirm-purge`: deletes the business-owned catalogs (rows
 * cascade), the leftovers, and clears `catalog_id` / `rows_revision`. Since
 * CAT-3 the rows are the source of truth: the purge refuses (deleting
 * nothing) unless `--confirm-purge` is given and every targeted business's
 * menu JSON still matches its rows (parity), with their heads locked.
 *
 * `--json` prints the full report as JSON. DATABASE_URL only, never printed;
 * `--db` must name its database. Prints ids and counts, no menu content.
 */
import type { BackfillReport } from 'src/modules/catalog';
import { runBackfill, runPurge } from 'src/modules/catalog';
import { ArgError, businessIds, connect, fail, has } from './catalog-script-db';

const GATE_LABELS: Record<string, string> = {
  g1DuplicateIds:
    'G1 duplicate item/category/group ids (later copies → leftovers)',
  g2DuplicateOptionIds:
    'G2 duplicate option ids (blocks the business: fallback key needs a migration)',
  g3DanglingCategoryIds:
    'G3 items with a dangling categoryId (hidden placeholder category)',
  g4DuplicateCodes: 'G4 duplicate barcodes / SKUs (later items → leftovers)',
  g5ExtraHeadRows:
    'G5 extra menu_items rows (first by created_at kept; rest → leftovers)',
  g6UnknownKeys: 'G6 unknown keys + superseded fields (→ leftovers)',
  g7Unrepresentable:
    'G7 values not representable in their column (→ leftovers)',
};

function print(r: BackfillReport, database: string) {
  console.log(
    `catalog-backfill: ${r.mode === 'apply' ? 'APPLIED' : 'DRY RUN (nothing written; pass --apply)'} on ${database}`,
  );
  console.log(`businesses with a menu: ${r.businesses}`);
  console.log('gates (G1–G7):');
  for (const [k, label] of Object.entries(GATE_LABELS)) {
    console.log(`  ${label}: ${r.gates[k as keyof typeof r.gates]}`);
  }
  console.log('notes:');
  for (const [k, v] of Object.entries(r.notes)) console.log(`  ${k}: ${v}`);
  console.log('status:');
  for (const [k, v] of Object.entries(r.byStatus).sort())
    console.log(`  ${k}: ${v}`);
  console.log('row totals:');
  for (const [k, v] of Object.entries(r.totals).sort())
    console.log(`  ${k}: ${v}`);
  console.log(
    'per business (id status rev items/categories/options/leftovers gates):',
  );
  for (const b of r.perBusiness) {
    const g = Object.entries(b.gates)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${k.slice(0, 2).toUpperCase()}=${v}`)
      .join(' ');
    console.log(
      `  ${b.businessId} ${b.status} r${b.revision} ` +
        `${b.counts.items ?? 0}/${b.counts.categories ?? 0}/${b.counts.options ?? 0}/${b.leftovers}` +
        (g ? ` ${g}` : '') +
        (b.blockedBy ? ` blockedBy=${b.blockedBy.join(',')}` : '') +
        (b.parity && b.blockedBy?.includes('parity')
          ? ` parity(menu/priceBook/pricing/tax)=${b.parity.menu}/${b.parity.priceBook}/${b.parity.pricing}/${b.parity.tax}`
          : '') +
        (b.error ? ` error=${b.error}` : ''),
    );
  }
}

async function main() {
  const apply = has('apply');
  const purge = has('purge');
  if (apply && purge) throw new ArgError('--apply and --purge are exclusive');
  const only = businessIds();
  const { prisma, database } = connect();
  try {
    if (purge) {
      if (!only && !has('all')) {
        throw new ArgError('--purge needs --business=<id>,… or --all');
      }
      const r = await runPurge(prisma, {
        only,
        confirm: has('confirm-purge'),
      });
      console.log(
        `catalog-backfill: PURGED on ${database}: catalogs=${r.catalogs} leftovers=${r.leftovers} heads cleared=${r.heads}`,
      );
      return;
    }
    const report = await runBackfill(prisma, {
      apply,
      only,
      force: has('force'),
    });
    if (has('json')) console.log(JSON.stringify(report, null, 2));
    else print(report, database);
    if (
      (report.byStatus.failed ?? 0) > 0 ||
      (report.byStatus.blocked ?? 0) > 0
    ) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(fail);
