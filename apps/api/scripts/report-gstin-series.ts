/**
 * RX-23 (retail-erp-plan §6 lane D): which existing outlets on one GSTIN
 * already share a document series. **Read-only**: it reports and changes
 * nothing.
 *
 * Outlets are grouped the way the series guard compares them
 * (`sameGstinBusinesses`): the same Settings › Tax GSTIN (`registeredGstinOf`)
 * and the same owner, or the same franchise company (both outlets
 * `franchise_relation = 'company'`). Another owner's outlet is never grouped
 * with them. For each group it reports:
 *
 *   1. prefix clashes   two or more outlets whose current invoice prefix
 *                       prints the same compact prefix (`seriesPrefixKey`):
 *                       their next invoices, credit notes, debit notes and
 *                       challans would repeat. Saving tax settings on one
 *                       of them now refuses that prefix (SERIES_PREFIX_TAKEN).
 *   2. issued clashes   a number head (`INV2627/`, legacy `INV/2026-27/`)
 *                       already issued by two or more outlets of the group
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

/** Owner / company components among outlets that share one GSTIN. */
function groupsOf(rows: Row[]): Row[][] {
  const parent = rows.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      const linked =
        a.owner_id === b.owner_id ||
        (!!a.franchise_id &&
          a.franchise_id === b.franchise_id &&
          a.franchise_relation === 'company' &&
          b.franchise_relation === 'company');
      if (linked) parent[find(i)] = find(j);
    }
  }
  const out = new Map<number, Row[]>();
  rows.forEach((r, i) => {
    const k = find(i);
    out.set(k, [...(out.get(k) ?? []), r]);
  });
  return [...out.values()].filter((g) => g.length > 1);
}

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
    const groups: Array<{ gstin: string; rows: Row[] }> = [];
    for (const [gstin, list] of byGstin) {
      for (const g of groupsOf(list)) groups.push({ gstin, rows: g });
    }
    console.log(
      `GST businesses: ${rows.length}; with a valid GSTIN: ${[...byGstin.values()].flat().length}; ` +
        `same-GSTIN groups (same owner or company): ${groups.length}`,
    );

    let prefixClashes = 0;
    let issuedClashes = 0;
    for (const { gstin, rows: group } of groups) {
      const lines: string[] = [];
      const byKey = new Map<string, Row[]>();
      for (const r of group) {
        const k = seriesPrefixKey(prefixOf(r.settings));
        byKey.set(k, [...(byKey.get(k) ?? []), r]);
      }
      for (const [k, list] of byKey) {
        if (list.length < 2) continue;
        prefixClashes++;
        lines.push(
          `  prefix ${k}: ${list.map((r) => r.slug + (r.status && r.status !== 'active' ? ` [${r.status}]` : '')).join(', ')}`,
        );
      }

      const ids = group.map((r) => r.id);
      const issued = await prisma.$queryRaw<
        Array<{ head: string; outlets: bigint; slugs: string[] }>
      >`
        WITH numbers AS (
          SELECT business_id, invoice_number AS n FROM orders
            WHERE business_id = ANY(${ids}::text[]) AND invoice_number IS NOT NULL
          UNION ALL
          SELECT business_id, credit_note_number FROM refunds
            WHERE business_id = ANY(${ids}::text[]) AND credit_note_number IS NOT NULL
        ), heads AS (
          SELECT DISTINCT business_id,
            upper(CASE WHEN n ~ '^[^/]+/[^/]+/' THEN split_part(n, '/', 1) || '/' || split_part(n, '/', 2) || '/'
                       ELSE split_part(n, '/', 1) || '/' END) AS head
          FROM numbers
        )
        SELECT h.head, count(*) AS outlets, array_agg(b.slug ORDER BY b.slug) AS slugs
        FROM heads h JOIN businesses b ON b.id = h.business_id
        GROUP BY h.head HAVING count(*) > 1
        ORDER BY h.head`;
      for (const i of issued) {
        issuedClashes++;
        lines.push(
          `  issued ${i.head} by ${Number(i.outlets)} outlets: ${i.slugs.join(', ')}`,
        );
      }
      if (lines.length) {
        console.log(`GSTIN ${maskGstin(gstin)} (${group.length} outlets):`);
        for (const l of lines) console.log(l);
      }
    }
    console.log(
      `Prefix clashes: ${prefixClashes}; issued-number clashes: ${issuedClashes}` +
        (prefixClashes + issuedClashes
          ? ' (pick a distinct prefix per outlet in Settings › Tax; issued repeats need a CA review)'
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
