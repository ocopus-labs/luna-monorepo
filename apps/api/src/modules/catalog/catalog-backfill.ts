import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { PricingMenu, SubmittedLine } from '@ocopus/domain';
import { materialisePriceBook, priceBookOf } from 'src/lib/sync/price-book';
import type { MenuResponse } from 'src/modules/menu';
import {
  canonicalMenu,
  diffValues,
  menuDiff,
  stableStringify,
  withCanonicalRemovals,
  type ValueDiff,
} from './catalog-normalise';
import {
  cartsFor,
  comparePricing,
  compareTax,
  type PricingMismatch,
} from './catalog-pricing-parity';
import {
  headInfo,
  loadCatalogRows,
  loadHeads,
  loadOverrides,
  type HeadRow,
  type RawDb,
} from './catalog-rows.store';
import {
  assembleMenu,
  explodeMenu,
  menuResponseOf,
  type CatalogHeadInfo,
  type ExplodeContext,
  type ExplodeResult,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';
import { readMenu, readPricingMenu } from './catalog-reader';

/**
 * The catalog parity run (`scripts/catalog-parity.ts`) and the pure explode
 * checks the CAT-2 backfill used. Nothing in the running app calls these.
 *
 * **CAT-7a: the rows are the only source of truth.** The JSON copy is
 * retired, so there is nothing to back-fill from and nothing to compare the
 * rows with: the backfill and purge runs are gone (the script refuses), and
 * the parity run is rows-only. Per business it checks that the app's reads
 * equal an independent table-by-table load of the effective catalog, that
 * the stored price book of the current revision equals the one the rows
 * give, and that order pricing over each cart's pricing menu equals pricing
 * over the full menu.
 */

export function rowCounts(rows: RowSet): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rows)) {
    if (Array.isArray(v)) out[k] = v.length;
  }
  out.archivedPlaceholderItems = rows.items.filter((i) => i.archivedAt).length;
  return out;
}

/** Businesses that have a menu head, optionally limited to `only`. */
export async function businessesWithMenus(
  db: RawDb,
  only?: string[],
): Promise<string[]> {
  const rows = only?.length
    ? await db.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT business_id AS id FROM menu_items
         WHERE business_id IN (${Prisma.join(only)}) ORDER BY 1`
    : await db.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT business_id AS id FROM menu_items ORDER BY 1`;
  return rows.map((r) => r.id);
}

/** Canonical RowSet (arrays sorted), for comparing two row sets. */
export function canonicalRows(rows: RowSet): string {
  const sorted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rows)) {
    sorted[k] = Array.isArray(v) ? v.map((r) => stableStringify(r)).sort() : v;
  }
  return stableStringify(sorted);
}

export interface MenuParity {
  ok: boolean;
  /** Under the normaliser: `GET menu` over the blob vs the assembled rows. */
  menuDiffs: ValueDiff[];
  priceBookDiffs: ValueDiff[];
  pricing: { checked: number; mismatches: PricingMismatch[] };
  tax: { checked: number; mismatches: string[] };
}

/**
 * Parity of a menu blob with a menu assembled from rows: the wire (under the
 * normaliser), the price book, order pricing over carts covering every item
 * and option, and per-item tax. Pure (explode/assemble round trips, specs).
 */
export function menuParity(
  rawMenuData: unknown,
  head: CatalogHeadInfo,
  rows: RowSet,
  overrides: readonly OverrideRow[] = [],
): MenuParity {
  // Legacy object removals are served as their names from rows (a visible
  // fix, not a regression): compare against that.
  const menuData = withCanonicalRemovals(rawMenuData);
  const expected = menuResponseOf(menuData, head);
  const actual = assembleMenu(rows, overrides);
  const menuDiffs = menuDiff(expected, actual);
  const priceBookDiffs = diffValues(
    canonicalMenu(priceBookOf(menuData)),
    canonicalMenu(priceBookOf(actual)),
  );
  const pricing = comparePricing(expected, actual, cartsFor(menuData));
  const tax = compareTax(expected, actual);
  return {
    ok:
      menuDiffs.length === 0 &&
      priceBookDiffs.length === 0 &&
      pricing.mismatches.length === 0 &&
      tax.mismatches.length === 0,
    menuDiffs,
    priceBookDiffs,
    pricing,
    tax,
  };
}

/**
 * Explode a menu blob and say whether its rows are faithful: blocked on G2,
 * on a real category that looks like a placeholder, or when the rows would
 * not assemble back to the same menu, price book, prices or tax. Pure (the
 * explode specs; nothing writes a blob's rows since CAT-7a).
 */
export function planBusiness(
  menuData: unknown,
  ctx: ExplodeContext,
): { ex: ExplodeResult; parity: MenuParity; blockedBy: string[] } {
  const ex = explodeMenu(menuData, ctx);
  const parity = menuParity(menuData, ctx.head, ex.rows);
  const blockedBy: string[] = [];
  if (ex.gates.g2DuplicateOptionIds > 0) blockedBy.push('G2');
  if (ex.notes.placeholderLookalikes > 0)
    blockedBy.push('placeholder-lookalike');
  if (!parity.ok) blockedBy.push('parity');
  return { ex, parity, blockedBy };
}

// ── Parity (rows only, CAT-7a) ──────────────────────────────────────────

export interface BusinessParity {
  businessId: string;
  ok: boolean;
  /** The business has a head but no catalog yet (an empty menu; not a failure). */
  empty: boolean;
  /**
   * `readMenu` (the one-statement `GET …/menu`) vs the effective catalog
   * loaded table by table (own ∪ brand, overrides applied), under the
   * normaliser.
   */
  menuDiffs: ValueDiff[];
  /** The same, byte for byte apart from row `version`s. */
  exact: boolean;
  /**
   * The stored price book of the head's revision (`menu_revisions`) vs the
   * price book of what the rows serve. `null` when that revision's book is
   * gone (30-day retention) or was never written (revision 0).
   */
  priceBookDiffs: ValueDiff[] | null;
  /** Every generated cart priced over `readPricingMenu(cart)` vs the full menu. */
  pricing: { checked: number; mismatches: PricingMismatch[] };
  /** Per-item tax: the read menu vs the full menu. */
  tax: { checked: number; mismatches: string[] };
}

export interface ParityReport {
  businesses: number;
  mismatched: number;
  empty: number;
  exact: number;
  priceBooks: { checked: number; missing: number };
  pricingChecks: number;
  corpus: {
    cases: number;
    checks: number;
    mismatches: number;
    details: string[];
  };
  perBusiness: BusinessParity[];
}

/**
 * The business's effective menu loaded independently of the reader: every
 * catalog of its read scope table by table, all its overrides, local
 * winning id collisions.
 */
async function independentMenuOf(
  db: RawDb,
  businessId: string,
  head: HeadRow,
  ownId: string | undefined,
): Promise<MenuResponse> {
  const overrides = await loadOverrides(db, businessId);
  const all = await loadCatalogRows(db, businessId, headInfo(head));
  return assembleMenu(all, overrides, { localCatalogId: ownId });
}

/** A JSON copy of `v` without any `version` key (rows' concurrency tokens). */
function withoutVersions(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v, (k, x: unknown) => (k === 'version' ? undefined : x)),
  );
}

/** The stored price book of `revision`, if it is still kept. */
async function storedPriceBook(
  db: RawDb,
  businessId: string,
  revision: number,
): Promise<unknown> {
  // RX-17b: a v3 row is a delta against its base's full book.
  const [row] = await db.$queryRaw<
    { pricing: unknown; base_pricing: unknown }[]
  >`
    SELECT r.pricing, b.pricing AS base_pricing
      FROM menu_revisions r
      LEFT JOIN menu_revisions b
        ON b.business_id = r.business_id AND b.revision = r.base_revision
       AND b.base_revision IS NULL
     WHERE r.business_id = ${businessId} AND r.revision = ${revision}`;
  return row
    ? (materialisePriceBook(row.pricing, row.base_pricing) ?? undefined)
    : undefined;
}

/** Rows-only parity of one business (read-only; run inside one snapshot). */
export async function parityOne(
  db: RawDb,
  businessId: string,
): Promise<BusinessParity> {
  const [head] = await loadHeads(db, businessId);
  const [own] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM catalogs WHERE business_id = ${businessId}`;
  const read = await readMenu(db, businessId);
  const none = { checked: 0, mismatches: [] };
  if (!head) {
    return {
      businessId,
      ok: true,
      empty: true,
      menuDiffs: [],
      exact: true,
      priceBookDiffs: null,
      pricing: none,
      tax: { checked: 0, mismatches: [] },
    };
  }
  const full = await independentMenuOf(db, businessId, head, own?.id);
  const menuDiffs = menuDiff(full, read);
  // Byte-exact apart from row `version`s (the independent load has none).
  const exact =
    stableStringify(withoutVersions({ ...full, groups: full.groups ?? [] })) ===
    stableStringify(withoutVersions({ ...read, groups: read.groups ?? [] }));

  const stored = await storedPriceBook(db, businessId, head.revision);
  const priceBookDiffs =
    stored === undefined
      ? null
      : diffValues(canonicalMenu(stored), canonicalMenu(priceBookOf(read)));

  const mismatches: PricingMismatch[] = [];
  let checked = 0;
  for (const cart of cartsFor(full)) {
    const subset = await readPricingMenu(
      db,
      businessId,
      cart.map((l) => l.menuItemId),
    );
    const r = comparePricing(full, subset, [cart]);
    checked += r.checked;
    mismatches.push(...r.mismatches);
  }
  const tax = compareTax(full, read);
  return {
    businessId,
    ok:
      menuDiffs.length === 0 &&
      (priceBookDiffs?.length ?? 0) === 0 &&
      mismatches.length === 0 &&
      tax.mismatches.length === 0,
    empty: !own,
    menuDiffs,
    exact,
    priceBookDiffs,
    pricing: { checked, mismatches },
    tax,
  };
}

/** A pricing-parity corpus case (`hub-runtime-parity.json` › `pricingParity`). */
export interface CorpusCase {
  id: string;
  menu: string;
  lines: SubmittedLine[];
}

/**
 * The FND-0a cart corpus: each case priced over its corpus menu and over
 * that menu exploded and assembled again.
 */
export function corpusParity(corpus: {
  menus: Record<string, unknown>;
  cases: CorpusCase[];
}): ParityReport['corpus'] {
  const details: string[] = [];
  let checks = 0;
  let mismatches = 0;
  const assembled = new Map<string, unknown>();
  for (const [name, menu] of Object.entries(corpus.menus)) {
    const ex = explodeMenu(menu, {
      businessId: 'corpus',
      catalogId: 'corpus',
      head: { revision: 0, menuVersion: 1 },
      now: '2026-01-01T00:00:00.000Z',
    });
    assembled.set(name, assembleMenu(ex.rows));
  }
  for (const c of corpus.cases) {
    const left = corpus.menus[c.menu] as PricingMenu;
    const right = assembled.get(c.menu) as PricingMenu;
    const r = comparePricing(left, right, [c.lines, ...cartsFor(left)]);
    const t = compareTax(left, right);
    checks += r.checked + t.checked;
    mismatches += r.mismatches.length + t.mismatches.length;
    if (r.mismatches.length || t.mismatches.length)
      details.push(
        `${c.id}: ${r.mismatches.length} pricing, ${t.mismatches.length} tax mismatch(es)`,
      );
  }
  return { cases: corpus.cases.length, checks, mismatches, details };
}

export async function runParity(
  prisma: PrismaClient,
  opts: {
    only?: string[];
    corpus?: { menus: Record<string, unknown>; cases: CorpusCase[] };
  },
): Promise<ParityReport> {
  const list = await businessesWithMenus(prisma, opts.only);
  const report: ParityReport = {
    businesses: list.length,
    mismatched: 0,
    empty: 0,
    exact: 0,
    priceBooks: { checked: 0, missing: 0 },
    pricingChecks: 0,
    corpus: opts.corpus
      ? corpusParity(opts.corpus)
      : { cases: 0, checks: 0, mismatches: 0, details: [] },
    perBusiness: [],
  };
  for (const businessId of list) {
    // One REPEATABLE READ snapshot per business: head and rows agree.
    const p = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
        return parityOne(tx, businessId);
      },
      { timeout: 120_000 },
    );
    report.perBusiness.push(p);
    if (!p.ok) report.mismatched++;
    if (p.empty) report.empty++;
    if (p.exact) report.exact++;
    if (p.priceBookDiffs === null) report.priceBooks.missing++;
    else report.priceBooks.checked++;
    report.pricingChecks += p.pricing.checked;
  }
  return report;
}
