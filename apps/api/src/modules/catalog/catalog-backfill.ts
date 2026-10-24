import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { PricingMenu, SubmittedLine } from '@ocopus/domain';
import { priceBookOf } from 'src/lib/sync/price-book';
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
  deleteCatalogRows,
  headInfo,
  insertLeftovers,
  insertRowSet,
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
  type ExplodeNotes,
  type ExplodeResult,
  type GateCounts,
  type Leftover,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';
import { readMenu, readPricingMenu } from './catalog-reader';

/**
 * The CAT-2 backfill, purge and parity runs (foundations plan §3.8), shared
 * by `scripts/backfill-catalog-rows.ts` and `scripts/catalog-parity.ts`.
 * Nothing in the running app calls these.
 */

export interface BusinessBackfill {
  businessId: string;
  status: 'written' | 'would-write' | 'up-to-date' | 'blocked' | 'failed';
  revision: number;
  counts: Record<string, number>;
  gates: GateCounts;
  notes: ExplodeNotes;
  leftovers: number;
  /** Why a business is `blocked`: `G2`, `placeholder-lookalike`, `parity`. */
  blockedBy?: string[];
  /** In-memory parity of the exploded rows (differences per check). */
  parity?: { menu: number; priceBook: number; pricing: number; tax: number };
  error?: string;
}

export interface BackfillReport {
  mode: 'dry-run' | 'apply';
  businesses: number;
  gates: GateCounts;
  notes: ExplodeNotes;
  totals: Record<string, number>;
  byStatus: Record<string, number>;
  perBusiness: BusinessBackfill[];
}

const zeroGates = (): GateCounts => ({
  g1DuplicateIds: 0,
  g2DuplicateOptionIds: 0,
  g3DanglingCategoryIds: 0,
  g4DuplicateCodes: 0,
  g5ExtraHeadRows: 0,
  g6UnknownKeys: 0,
  g7Unrepresentable: 0,
});
const zeroNotes = (): ExplodeNotes => ({
  itemsWithoutCategoryId: 0,
  placeholderItems: 0,
  danglingModifierGroupIds: 0,
  danglingStaffOrResourceIds: 0,
  placeholderLookalikes: 0,
});

function add<T extends object>(into: T, from: T): void {
  for (const [k, v] of Object.entries(from)) {
    (into as Record<string, number>)[k] =
      ((into as Record<string, number>)[k] ?? 0) + (v as number);
  }
}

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

async function knownIds(db: RawDb, businessId: string) {
  const staff = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM business_users WHERE business_id = ${businessId}`;
  const resources = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM resources WHERE business_id = ${businessId}`;
  return {
    knownStaffIds: new Set(staff.map((r) => r.id)),
    knownResourceIds: new Set(resources.map((r) => r.id)),
  };
}

/** G5: the later head rows, archived whole as leftovers. */
function extraHeadLeftovers(heads: HeadRow[]): Leftover[] {
  return heads.slice(1).map((h) => ({
    path: `menu_items/${h.id}`,
    reason: 'G5-extra-head' as const,
    value: {
      id: h.id,
      createdAt: h.createdAt,
      revision: h.revision,
      menuVersion: h.menuVersion,
      categories: h.categories,
    },
  }));
}

/** Canonical RowSet (arrays sorted) for the write-back check. */
export function canonicalRows(rows: RowSet): string {
  const sorted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rows)) {
    sorted[k] = Array.isArray(v) ? v.map((r) => stableStringify(r)).sort() : v;
  }
  return stableStringify(sorted);
}

export interface MenuParity {
  ok: boolean;
  /** Under the normaliser: `GET menu` over the JSON vs the assembled rows. */
  menuDiffs: ValueDiff[];
  priceBookDiffs: ValueDiff[];
  pricing: { checked: number; mismatches: PricingMismatch[] };
  tax: { checked: number; mismatches: string[] };
}

/**
 * Parity of a menu blob with a menu assembled from rows: the wire (under the
 * normaliser), the price book, order pricing over carts covering every item
 * and option, and per-item tax. Pure.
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
 * Explode a business's blob and decide whether it may be written: blocked
 * on G2, on a real category that looks like a placeholder, or when the rows
 * would not assemble back to the same menu, price book, prices or tax (any
 * G1/G3/G4/G7 repair that changes what the business sells or charges).
 * Pure; the backfill writes only an unblocked plan.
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

export class BackfillMismatchError extends Error {
  override name = 'BackfillMismatchError';
}

/**
 * Explode and (with `apply`) write one business, in one transaction behind
 * the head-row lock (`FOR UPDATE`, as `saveMenuData` takes), so no catalog
 * write can land between the read and `rows_revision = revision`. The rows
 * are read back and compared with what was exploded before commit.
 */
async function backfillOne(
  prisma: PrismaClient,
  businessId: string,
  opts: { apply: boolean; force: boolean; now: string },
): Promise<BusinessBackfill> {
  const run = async (tx: RawDb): Promise<BusinessBackfill> => {
    const heads = await loadHeads(tx, businessId, { forUpdate: opts.apply });
    const head = heads[0];
    if (!head) throw new Error('no menu head');
    if (opts.apply) {
      if (
        !opts.force &&
        head.catalogId &&
        head.rowsRevision === head.revision
      ) {
        return {
          businessId,
          status: 'up-to-date',
          revision: head.revision,
          counts: {},
          gates: zeroGates(),
          notes: zeroNotes(),
          leftovers: 0,
        };
      }
    }
    const [existing] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogs WHERE business_id = ${businessId}`;
    const catalogId = existing?.id ?? (opts.apply ? randomUUID() : 'dry-run');
    const { ex, parity, blockedBy } = planBusiness(head.categories, {
      businessId,
      catalogId,
      head: headInfo(head),
      now: opts.now,
      ...(await knownIds(tx, businessId)),
    });
    ex.gates.g5ExtraHeadRows = heads.length - 1;
    const leftovers = [...extraHeadLeftovers(heads), ...ex.leftovers];
    const blocked = blockedBy.length > 0;
    const result: BusinessBackfill = {
      businessId,
      status: blocked ? 'blocked' : opts.apply ? 'written' : 'would-write',
      revision: head.revision,
      counts: rowCounts(ex.rows),
      gates: ex.gates,
      notes: ex.notes,
      leftovers: leftovers.length,
      ...(blocked && { blockedBy }),
      parity: {
        menu: parity.menuDiffs.length,
        priceBook: parity.priceBookDiffs.length,
        pricing: parity.pricing.mismatches.length,
        tax: parity.tax.mismatches.length,
      },
    };
    if (!opts.apply || blocked) return result;

    if (!existing) {
      // One catalog per business, business-owned (no brand catalogs, Q4).
      await tx.$executeRaw`
        INSERT INTO catalogs (id, business_id, updated_at)
        VALUES (${catalogId}, ${businessId}, now())`;
    }
    await deleteCatalogRows(tx, businessId, catalogId);
    await tx.$executeRaw`DELETE FROM catalog_backfill_leftovers WHERE business_id = ${businessId}`;
    await insertRowSet(tx, businessId, catalogId, ex.rows);
    await insertLeftovers(tx, businessId, leftovers);
    await tx.$executeRaw`
      UPDATE menu_items SET catalog_id = ${catalogId}, rows_revision = revision
       WHERE id = ${head.id}`;

    const back = await loadCatalogRows(tx, businessId, headInfo(head), {
      onlyCatalogId: catalogId,
    });
    if (canonicalRows(back) !== canonicalRows(ex.rows)) {
      throw new BackfillMismatchError(
        'rows read back differ from the exploded rows',
      );
    }
    return result;
  };

  if (!opts.apply) {
    // Read-only transaction: the dry run cannot write.
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return run(tx);
      },
      { timeout: 120_000 },
    );
  }
  return prisma.$transaction((tx) => run(tx), {
    timeout: 120_000,
    maxWait: 20_000,
  });
}

export async function runBackfill(
  prisma: PrismaClient,
  opts: { apply: boolean; only?: string[]; force?: boolean; now?: Date },
): Promise<BackfillReport> {
  const now = (opts.now ?? new Date()).toISOString();
  const ids = await businessesWithMenus(prisma, opts.only);
  const report: BackfillReport = {
    mode: opts.apply ? 'apply' : 'dry-run',
    businesses: ids.length,
    gates: zeroGates(),
    notes: zeroNotes(),
    totals: {},
    byStatus: {},
    perBusiness: [],
  };
  for (const businessId of ids) {
    let r: BusinessBackfill;
    try {
      r = await backfillOne(prisma, businessId, {
        apply: opts.apply,
        force: opts.force ?? false,
        now,
      });
    } catch (e) {
      r = {
        businessId,
        status: 'failed',
        revision: 0,
        counts: {},
        gates: zeroGates(),
        notes: zeroNotes(),
        leftovers: 0,
        // Messages only (no SQL parameters, no menu data).
        error:
          e instanceof Error
            ? `${e.name}: ${e.message.split('\n')[0].slice(0, 300)}`
            : 'error',
      };
    }
    report.perBusiness.push(r);
    add(report.gates, r.gates);
    add(report.notes, r.notes);
    add(report.totals, { ...r.counts, leftovers: r.leftovers });
    report.byStatus[r.status] = (report.byStatus[r.status] ?? 0) + 1;
  }
  return report;
}

export class PurgeRefusedError extends Error {
  override name = 'PurgeRefusedError';
}

/**
 * Rollback (`--purge`): delete the business catalogs (business-owned; the
 * rows cascade), their leftovers, and clear `menu_items.catalog_id` /
 * `rows_revision`. Brand (franchise) catalogs are never touched.
 *
 * Since CAT-3 the rows are the source of truth and the JSON is their compat
 * copy, so a purge is only safe while that copy says exactly what the rows
 * say (the next write then rebuilds the rows from it). Guarded:
 * - `confirm` must be set (`--confirm-purge`);
 * - every targeted business's heads are locked, and a business whose rows
 *   are behind its revision, or whose JSON doesn't match its rows under
 *   the parity normaliser (menu, price book, pricing, tax), refuses the
 *   whole purge, naming it. Nothing is deleted then.
 * Row versions and archived item rows do not survive a purge (they aren't
 * in the JSON); the self-heal recreates the live rows at version 1.
 */
export async function runPurge(
  prisma: PrismaClient,
  opts: { only?: string[]; confirm?: boolean },
): Promise<{ catalogs: number; leftovers: number; heads: number }> {
  if (!opts.confirm) {
    throw new PurgeRefusedError(
      'rows are the catalog source of truth since CAT-3: pass --confirm-purge to delete them',
    );
  }
  const only = opts.only?.length ? opts.only : undefined;
  const scope = (col: string) =>
    only
      ? Prisma.sql`${Prisma.raw(col)} IN (${Prisma.join(only)})`
      : Prisma.sql`${Prisma.raw(col)} IS NOT NULL`;
  return prisma.$transaction(
    async (tx) => {
      // Lock every targeted head first: no catalog write can land between
      // the check and the delete.
      // Every business that owns a catalog here is checked (its heads
      // locked), whatever its head row names.
      const owners = await tx.$queryRaw<{ businessId: string }[]>`
        SELECT business_id AS "businessId" FROM catalogs
         WHERE business_id IS NOT NULL AND ${scope('business_id')}
         ORDER BY business_id`;
      const unsafe: string[] = [];
      for (const { businessId } of owners) {
        await tx.$queryRaw`
          SELECT id FROM menu_items WHERE business_id = ${businessId}
           ORDER BY id FOR UPDATE`;
        const p = await parityOne(tx, businessId);
        if (p.missing || !p.ok || p.stale) unsafe.push(businessId);
      }
      if (unsafe.length) {
        throw new PurgeRefusedError(
          `refused: the menu JSON of ${unsafe.length} business(es) does not match their rows, so purging would lose catalog data: ${unsafe.slice(0, 20).join(', ')}${unsafe.length > 20 ? ', …' : ''}`,
        );
      }
      const cleared = await tx.$executeRaw`
      UPDATE menu_items SET catalog_id = NULL, rows_revision = NULL
       WHERE ${scope('business_id')} AND (catalog_id IS NOT NULL OR rows_revision IS NOT NULL)`;
      // Combo rows first: their NO ACTION component FK can fire before the
      // cascade from catalogs reaches them.
      await tx.$executeRaw`
      DELETE FROM catalog_combo_components
       WHERE catalog_id IN (SELECT id FROM catalogs WHERE business_id IS NOT NULL AND ${scope('business_id')})`;
      const leftovers = await tx.$executeRaw`
      DELETE FROM catalog_backfill_leftovers WHERE ${scope('business_id')}`;
      const catalogs = await tx.$executeRaw`
      DELETE FROM catalogs WHERE business_id IS NOT NULL AND ${scope('business_id')}`;
      return { catalogs, leftovers, heads: cleared };
    },
    { timeout: 600_000 },
  );
}

// ── Parity ──────────────────────────────────────────────────────────────

export interface BusinessParity {
  businessId: string;
  ok: boolean;
  /** Under the normaliser: menu JSON vs assembled rows. */
  menuDiffs: ValueDiff[];
  priceBookDiffs: ValueDiff[];
  pricing: { checked: number; mismatches: PricingMismatch[] };
  tax: { checked: number; mismatches: string[] };
  /** Informational: item / category ids in a different raw array order. */
  orderDrift: { items: boolean; categories: boolean };
  /** Head moved since the backfill (`rows_revision` behind): rows are stale. */
  stale: boolean;
  missing?: boolean;
  /**
   * CAT-4: the app's read path. `menuDiffs`: `readMenu` (the one-statement
   * `GET …/menu`) vs the compat copy under the normaliser; `exact`: the
   * same JSON byte for byte apart from row `version`s (the back-filled
   * copies never carried them); `pricing`: every generated cart
   * priced over `readPricingMenu(cart's items)` vs the full menu.
   */
  reader?: {
    menuDiffs: ValueDiff[];
    exact: boolean;
    pricing: { checked: number; mismatches: PricingMismatch[] };
  };
}

export interface ParityReport {
  businesses: number;
  mismatched: number;
  /** CAT-4 read path: businesses whose reads differ / are byte-exact. */
  reader: { mismatched: number; exact: number; pricingChecks: number };
  missing: number;
  stale: number;
  orderDrift: { items: number; categories: number };
  pricingChecks: number;
  corpus: {
    cases: number;
    checks: number;
    mismatches: number;
    details: string[];
  };
  perBusiness: BusinessParity[];
}

const ids = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap((e) =>
        e && typeof (e as { id?: unknown }).id === 'string'
          ? [(e as { id: string }).id]
          : [],
      )
    : [];

export async function parityOne(
  db: RawDb,
  businessId: string,
): Promise<BusinessParity> {
  const [head] = await loadHeads(db, businessId);
  const empty = { checked: 0, mismatches: [] };
  if (!head?.catalogId) {
    return {
      businessId,
      ok: false,
      missing: true,
      stale: false,
      menuDiffs: [],
      priceBookDiffs: [],
      pricing: empty,
      tax: { checked: 0, mismatches: [] },
      orderDrift: { items: false, categories: false },
    };
  }
  // The compat JSON is the business's own catalog rows (CAT-3 writes only
  // the own catalog, without overrides), so the JSON is compared with those;
  // the app's reads serve the effective catalog (LOC-1: own ∪ brand,
  // overrides applied), compared below with an independent load of it.
  const [own] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM catalogs WHERE business_id = ${businessId}`;
  const ownId = own?.id ?? '';
  const rows = await loadCatalogRows(db, businessId, headInfo(head), {
    onlyCatalogId: ownId,
  });
  const actual = assembleMenu(rows);
  const parity = menuParity(head.categories, headInfo(head), rows);
  const raw = (head.categories ?? {}) as Record<string, unknown>;
  const orderDrift = {
    items: ids(raw.items).join() !== ids(actual.items).join(),
    categories: ids(raw.categories).join() !== ids(actual.categories).join(),
  };
  const effective = await effectiveMenuOf(db, businessId, head, ownId);
  const reader = await readerParity(
    db,
    businessId,
    head,
    effective ?? actual,
    effective !== null,
  );
  return {
    businessId,
    ok:
      parity.ok &&
      reader.menuDiffs.length === 0 &&
      reader.pricing.mismatches.length === 0,
    reader,
    stale: head.rowsRevision !== head.revision,
    menuDiffs: parity.menuDiffs,
    priceBookDiffs: parity.priceBookDiffs,
    pricing: parity.pricing,
    tax: parity.tax,
    orderDrift,
  };
}

/** A JSON copy of `v` without any `version` key (rows' concurrency tokens). */
function withoutVersions(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v, (k, x: unknown) => (k === 'version' ? undefined : x)),
  );
}

/**
 * LOC-1: the business's effective menu loaded independently of the reader
 * (every catalog of the read scope table by table, all its overrides, local
 * winning id collisions), or null when it adds nothing to the own rows (no
 * brand rows, no overrides: every single-outlet business), whose reads must
 * then equal the compat copy byte for byte.
 */
async function effectiveMenuOf(
  db: RawDb,
  businessId: string,
  head: HeadRow,
  ownId: string,
): Promise<MenuResponse | null> {
  const overrides = await loadOverrides(db, businessId);
  const [{ n }] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM catalogs c
      JOIN businesses b ON b.franchise_id = c.franchise_id AND b.currency = c.currency
     WHERE b.id = ${businessId}`;
  if (n === 0 && overrides.length === 0) return null;
  const all = await loadCatalogRows(db, businessId, headInfo(head));
  return assembleMenu(all, overrides, { localCatalogId: ownId });
}

/**
 * CAT-4: what the app reads (`readMenu`, `readPricingMenu`) against the
 * compat copy (or, LOC-1, the independently loaded effective menu `full`
 * when `effective`) and the full menu.
 */
async function readerParity(
  db: RawDb,
  businessId: string,
  head: HeadRow,
  full: MenuResponse,
  effective = false,
): Promise<NonNullable<BusinessParity['reader']>> {
  const menuData = effective
    ? {
        categories: full.categories,
        items: full.items,
        modifierGroups: full.modifierGroups,
        groups: full.groups ?? [],
      }
    : withCanonicalRemovals(head.categories);
  const expected = effective ? full : menuResponseOf(menuData, headInfo(head));
  const read = await readMenu(db, businessId);
  const menuDiffs = menuDiff(expected, read);
  // Byte-exact apart from row `version`s, which only a copy written since
  // CAT-3 carries (the back-filled copies predate them; reads always do).
  const exact =
    stableStringify(
      withoutVersions(
        effective ? full : menuResponseOf(head.categories, headInfo(head)),
      ),
    ) ===
    stableStringify(withoutVersions({ ...read, groups: read.groups ?? [] }));
  const mismatches: PricingMismatch[] = [];
  let checked = 0;
  for (const cart of cartsFor(menuData)) {
    const subset = await readPricingMenu(
      db,
      businessId,
      cart.map((l) => l.menuItemId),
    );
    const r = comparePricing(full, subset, [cart]);
    checked += r.checked;
    mismatches.push(...r.mismatches);
  }
  return { menuDiffs, exact, pricing: { checked, mismatches } };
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
    reader: { mismatched: 0, exact: 0, pricingChecks: 0 },
    missing: 0,
    stale: 0,
    orderDrift: { items: 0, categories: 0 },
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
    if (p.missing) report.missing++;
    else if (!p.ok) report.mismatched++;
    if (p.stale) report.stale++;
    if (p.orderDrift.items) report.orderDrift.items++;
    if (p.orderDrift.categories) report.orderDrift.categories++;
    report.pricingChecks += p.pricing.checked;
    if (p.reader) {
      if (p.reader.menuDiffs.length || p.reader.pricing.mismatches.length)
        report.reader.mismatched++;
      if (p.reader.exact) report.reader.exact++;
      report.reader.pricingChecks += p.reader.pricing.checked;
    }
  }
  return report;
}
