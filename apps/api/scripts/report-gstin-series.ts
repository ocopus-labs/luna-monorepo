/**
 * RX-23 (retail-erp-plan §6 lane D): which existing outlets on one GSTIN
 * already share a document series. **Read-only**: it reports and changes
 * nothing.
 *
 * Outlets are grouped the way the series guard compares them
 * (`sameGstinBusinesses`): the same Settings › Tax GSTIN (`registeredGstinOf`)
 * and the same owner on the same side of a franchise, or the same franchise
 * company (both outlets `franchise_relation = 'company'`). Another owner's
 * outlet is never grouped with them. Outlets are compared in pairs, as the
 * guard does. For each pair it reports:
 *
 *   1. prefix clashes   two outlets whose current invoice prefix
 *                       prints the same compact prefix (`seriesPrefixKey`):
 *                       their next invoices, credit notes, debit notes and
 *                       challans would repeat. Saving tax settings on one
 *                       of them now refuses that prefix (SERIES_PREFIX_TAKEN).
 *   2. issued clashes   a number head (`INV2627/`, legacy `INV/2026-27/`)
 *                       already issued by both outlets of the pair
 *                       (orders.invoice_number, refunds.credit_note_number):
 *                       numbers that may already repeat in that FY.
 *
 * Prints business slugs, a masked GSTIN (state code + last 3), prefixes and
 * counts only; never names, contact details or secrets. Exit code 0 either
 * way (it is a report, not a gate).
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/report-gstin-series.ts
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { registeredGstinOf, seriesPrefixKey } from '@ocopus/domain';

interface Row {
  id: string;
  slug: string;
  status: string | null;
  owner_id: string;
  franchise_id: string | null;
  franchise_relation: string | null;
  settings: unknown;
}

function maskGstin(gstin: string): string {
  return `${gstin.slice(0, 2)}**********${gstin.slice(-3)}`;
}

function prefixOf(settings: unknown): string | null {
  const tax = (settings as { tax?: { invoicePrefix?: unknown } } | null)?.tax;
  return typeof tax?.invoicePrefix === 'string' ? tax.invoicePrefix : null;
}

/**
 * Whether the series guard compares `a` and `b` (`sameGstinBusinesses`):
 * same owner on the same side of a franchise (a franchisee outlet only with
 * the same owner's franchisee outlets in that franchise), or two company
 * outlets of one franchise.
 */
function linked(a: Row, b: Row): boolean {
  const side = (r: Row) =>
    r.franchise_relation === 'franchisee' ? `f:${r.franchise_id}` : 'own';
  return (
    (a.owner_id === b.owner_id && side(a) === side(b)) ||
    (!!a.franchise_id &&
      a.franchise_id === b.franchise_id &&
      a.franchise_relation === 'company' &&
      b.franchise_relation === 'company')
  );
}

const label = (r: Row) =>
  r.slug + (r.status && r.status !== 'active' ? ` [${r.status}]` : '');

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT id, slug, status, owner_id, franchise_id, franchise_relation, settings
      FROM businesses
      WHERE settings->'tax'->>'regime' = 'gst_india'
      ORDER BY created_at`;
    const byGstin = new Map<string, Row[]>();
    for (const r of rows) {
      const g = registeredGstinOf(r.settings);
      if (g) byGstin.set(g, [...(byGstin.get(g) ?? []), r]);
    }

    let pairsCompared = 0;
    let prefixClashes = 0;
    let issuedClashes = 0;
    for (const [gstin, list] of byGstin) {
      // Pairwise, like the guard (not transitive).
      const pairs: Array<[Row, Row]> = [];
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (linked(list[i], list[j])) pairs.push([list[i], list[j]]);
        }
      }
      if (!pairs.length) continue;
      pairsCompared += pairs.length;

      const ids = [...new Set(pairs.flat().map((r) => r.id))];
      const heads = await prisma.$queryRaw<
        Array<{ business_id: string; head: string }>
      >`
        WITH numbers AS (
          SELECT business_id, invoice_number AS n FROM orders
            WHERE business_id = ANY(${ids}::text[]) AND invoice_number IS NOT NULL
          UNION ALL
          SELECT business_id, credit_note_number FROM refunds
            WHERE business_id = ANY(${ids}::text[]) AND credit_note_number IS NOT NULL
        )
        SELECT DISTINCT business_id,
          upper(CASE WHEN n ~ '^[^/]+/[^/]+/' THEN split_part(n, '/', 1) || '/' || split_part(n, '/', 2) || '/'
                     ELSE split_part(n, '/', 1) || '/' END) AS head
        FROM numbers`;
      const headsOf = new Map<string, Set<string>>();
      for (const h of heads) {
        headsOf.set(
          h.business_id,
          (headsOf.get(h.business_id) ?? new Set()).add(h.head),
        );
      }

      const lines: string[] = [];
      for (const [a, b] of pairs) {
        const ka = seriesPrefixKey(prefixOf(a.settings));
        if (ka === seriesPrefixKey(prefixOf(b.settings))) {
          prefixClashes++;
          lines.push(`  prefix ${ka}: ${label(a)}, ${label(b)}`);
        }
        const hb = headsOf.get(b.id) ?? new Set<string>();
        const shared = [...(headsOf.get(a.id) ?? [])]
          .filter((h) => hb.has(h))
          .sort();
        if (shared.length) {
          issuedClashes++;
          lines.push(`  issued ${shared.join(' ')}: ${label(a)}, ${label(b)}`);
        }
      }
      if (lines.length) {
        console.log(
          `GSTIN ${maskGstin(gstin)} (${ids.length} outlets compared):`,
        );
        for (const l of lines) console.log(l);
      }
    }
    console.log(
      `GST businesses: ${rows.length}; with a valid GSTIN: ${[...byGstin.values()].flat().length}; ` +
        `same-GSTIN pairs the guard compares: ${pairsCompared}`,
    );
    console.log(
      `Prefix clashes: ${prefixClashes}; issued-number clashes: ${issuedClashes} (pairs)` +
        (prefixClashes + issuedClashes
          ? '. Pick a distinct prefix per outlet in Settings › Tax; issued repeats need a CA review.'
          : ''),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'report failed');
  process.exitCode = 1;
});
