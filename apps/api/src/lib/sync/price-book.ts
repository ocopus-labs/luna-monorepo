import { Prisma } from '@prisma/client';
import { CATALOG_DELTA_MAX_ITEMS } from '@ocopus/domain';

/**
 * The menu price book (OFF-02a, BE-OFF-07, offline-write-brief §4.1).
 *
 * One `menu_revisions` row per catalog revision, written in the transaction
 * that bumps `menu_items.revision`, so the offline replay (OFF-03a) can price
 * a line from the revision the device cites instead of today's menu. It holds
 * exactly what the order pricing reads (`PricingMenu` in
 * `order-line-pricing.ts`, the tax lookup in `OrderService.resolveTax`): item
 * and option ids, names, prices, availability, kitchen routing, combo parts,
 * tax codes. No images, descriptions, recipes, costs or staff lists.
 */

export interface PriceBookOption {
  id: string;
  name: string;
  price: number;
  isAvailable?: boolean;
}

export interface PriceBookItem {
  id: string;
  name: string;
  price: number;
  categoryId?: string;
  isAvailable?: boolean;
  requiresKitchen?: boolean | null;
  isCombo?: boolean;
  comboComponents?: { menuItemId: string; name?: string; quantity: number }[];
  modifiers?: {
    sizes?: PriceBookOption[];
    spiceLevels?: PriceBookOption[];
    addOns?: PriceBookOption[];
  };
  modifierGroupIds?: string[];
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  /** TAX-2: per-unit MRP. */
  mrp?: number;
  /** CAT-9 (v2): the variant axes, in display order. */
  variantAxes?: { key: string; label?: string }[];
  /** CAT-9 (v2): the item's variants; present = sold only by variant. */
  variants?: PriceBookVariant[];
}

/** CAT-9: a variant in the price book (what pricing reads of it). */
export interface PriceBookVariant {
  id: string;
  values?: Record<string, string>;
  /** Absent = the item's price. */
  price?: number;
  /** Absent = the item's MRP. */
  mrp?: number;
  isAvailable?: boolean;
  sku?: string;
}

export interface PriceBookGroup {
  id: string;
  name: string;
  required?: boolean;
  multiSelect?: boolean;
  minSelections?: number;
  maxSelections?: number;
  options: PriceBookOption[];
}

export interface PriceBookCategory {
  id: string;
  isActive?: boolean;
  requiresKitchen?: boolean;
}

/**
 * A `PricingMenu` (order-line-pricing.ts) plus the category kitchen flags.
 * `v: 2` (CAT-9) when an item carries variants; else `v: 1`, byte-for-byte
 * as before, so existing books replay and compare unchanged. Readers take
 * both (a v1 book simply has no variants).
 */
export interface PriceBook {
  v: 1 | 2;
  items: PriceBookItem[];
  modifierGroups: PriceBookGroup[];
  categories: PriceBookCategory[];
}

type Loose = Record<string, unknown>;

const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter(isObj) : []);
/**
 * A number the way order pricing reads it (`Number(menuItem.price)` in
 * `order-line-pricing.ts`, `Number(option.price)` in the modifier check): a
 * numeric string (a raw franchise template, an old blob) counts.
 */
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;
const bool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : undefined;

/** Drop `undefined` keys so the stored JSON stays small. */
function compact<T extends Loose>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as T;
}

function option(o: Loose): PriceBookOption {
  return compact({
    id: str(o.id) ?? '',
    name: str(o.name) ?? '',
    price: num(o.price) ?? 0,
    isAvailable: bool(o.isAvailable),
  });
}

function options(v: unknown): PriceBookOption[] | undefined {
  return Array.isArray(v) ? list(v).map(option) : undefined;
}

/** The pricing projection of a menu (`MenuData`, e.g. the assembled catalog rows). */
export function priceBookOf(menuData: unknown): PriceBook {
  const data = isObj(menuData) ? menuData : {};
  const items = list(data.items).map((i): PriceBookItem => {
    const mods = isObj(i.modifiers) ? i.modifiers : undefined;
    const modifiers = mods
      ? compact({
          sizes: options(mods.sizes),
          spiceLevels: options(mods.spiceLevels),
          addOns: options(mods.addOns),
        })
      : undefined;
    return compact({
      id: str(i.id) ?? '',
      name: str(i.name) ?? '',
      price: num(i.price) ?? 0,
      categoryId: str(i.categoryId),
      isAvailable: bool(i.isAvailable),
      requiresKitchen:
        i.requiresKitchen === null ? null : bool(i.requiresKitchen),
      isCombo: bool(i.isCombo),
      comboComponents: Array.isArray(i.comboComponents)
        ? list(i.comboComponents).map((c) =>
            compact({
              menuItemId: str(c.menuItemId) ?? '',
              name: str(c.name),
              quantity: num(c.quantity) ?? 1,
            }),
          )
        : undefined,
      modifiers:
        modifiers && Object.keys(modifiers).length ? modifiers : undefined,
      modifierGroupIds: Array.isArray(i.modifierGroupIds)
        ? i.modifierGroupIds.filter((g): g is string => typeof g === 'string')
        : undefined,
      taxCode: str(i.taxCode),
      taxCategory: str(i.taxCategory),
      customTaxRate: num(i.customTaxRate),
      ...variantFields(i),
    });
  });
  const modifierGroups = list(data.modifierGroups).map((g): PriceBookGroup =>
    compact({
      id: str(g.id) ?? '',
      name: str(g.name) ?? '',
      required: bool(g.required),
      multiSelect: bool(g.multiSelect),
      minSelections: num(g.minSelections),
      maxSelections: num(g.maxSelections),
      options: options(g.options) ?? [],
    }),
  );
  const categories = list(data.categories).map((c): PriceBookCategory =>
    compact({
      id: str(c.id) ?? '',
      isActive: bool(c.isActive),
      requiresKitchen: bool(c.requiresKitchen),
    }),
  );
  const v = items.some((i) => i.variants !== undefined) ? 2 : 1;
  return { v, items, modifierGroups, categories };
}

/**
 * CAT-9: an item's variant fields for the book. Absent when it has none, so
 * a book without variants is exactly v1's. MRP rides along only for variant
 * items (v1 books never carried it).
 */
function variantFields(i: Loose): Partial<PriceBookItem> {
  if (!Array.isArray(i.variants) || i.variants.length === 0) return {};
  const variants = list(i.variants).map((v): PriceBookVariant =>
    compact({
      id: str(v.id) ?? '',
      values: isObj(v.values)
        ? (Object.fromEntries(
            Object.entries(v.values).filter(([, x]) => typeof x === 'string'),
          ) as Record<string, string>)
        : undefined,
      price: num(v.price),
      mrp: num(v.mrp),
      isAvailable: bool(v.isAvailable),
      sku: str(v.sku),
    }),
  );
  const axes = Array.isArray(i.variantAxes)
    ? list(i.variantAxes)
        .filter((a) => typeof a.key === 'string')
        .map((a) => compact({ key: a.key as string, label: str(a.label) }))
    : undefined;
  return compact({
    mrp: num(i.mrp),
    variantAxes: axes?.length ? axes : undefined,
    variants,
  });
}

/** The change set column value of a revision (see `recordMenuRevision`). */
function changesJson(
  changedItemIds: readonly string[] | null | undefined,
): string | null {
  return changedItemIds && changedItemIds.length <= CATALOG_DELTA_MAX_ITEMS
    ? JSON.stringify({ items: [...new Set(changedItemIds)].sort() })
    : null;
}

/**
 * RX-17b (v3): a price-book row stored as a delta against the full book of
 * an earlier revision of the same business (`base`, also in the row's
 * `base_revision` column). `items` are the book entries of every item that
 * changed since `base` (as they are at this revision; an entry keeps its
 * base position, an item new since `base` goes last), `removed` the ids of
 * items gone since `base`. `modifierGroups` and `categories` are the
 * base's: a delta is only written when they did not change. A reader never
 * sees one: `materialisePriceBook` / `readPriceBook` turn it into the
 * `PriceBook` (v1/v2) a full assembly at the same revision gives.
 */
export interface PriceBookDelta {
  v: 3;
  /**
   * Informational copy of the row's `base_revision`: readers and writers
   * resolve the base from the column (same business), never from this.
   */
  base: number;
  items: PriceBookItem[];
  removed: string[];
}

/** What a `menu_revisions.pricing` holds: a full book (v1/v2) or a v3 delta. */
export type StoredPriceBook = PriceBook | PriceBookDelta;

/**
 * A delta grows with every distinct item changed since its base. Its JSON
 * text may not pass the base book's stored (compressed, so a few times
 * smaller than its text: deltas roll over early, by design) size, nor this
 * absolute cap; past either, the write stores a full book instead (a new
 * base, built in the database from the base and the delta). So a delta
 * stays small to rewrite, it is never bigger than storing the book itself,
 * and replay reads at most one full book plus that.
 */
export const PRICE_BOOK_DELTA_MAX_BYTES = 512 * 1024;
/** A base this small never limits its delta below this (tiny menus). */
export const PRICE_BOOK_DELTA_MIN_BYTES = 16 * 1024;

export function isPriceBookDelta(v: unknown): v is PriceBookDelta {
  return (
    isObj(v) &&
    v.v === 3 &&
    typeof v.base === 'number' &&
    Array.isArray(v.items) &&
    Array.isArray(v.removed)
  );
}

function isFullBook(v: unknown): v is PriceBook {
  return (
    isObj(v) &&
    (v.v === 1 || v.v === 2) &&
    Array.isArray(v.items) &&
    Array.isArray(v.modifierGroups) &&
    Array.isArray(v.categories)
  );
}

/**
 * The `PriceBook` of a stored row: a full book (v1/v2) as stored, a v3 delta
 * applied to its base's full book. `null` when it can't be materialised (a
 * delta without its base, or a base that isn't a full book): the caller
 * treats the revision as not kept. Pure.
 *
 * Applying a delta: every base entry whose id the delta carries is replaced
 * in place, one whose id it removes is dropped, the rest stay; then the
 * delta's entries for items the base doesn't have are appended in delta
 * order. `v` is 2 when an item has variants, as `priceBookOf` decides.
 */
export function materialisePriceBook(
  stored: unknown,
  base?: unknown,
): PriceBook | null {
  if (!isPriceBookDelta(stored)) return isFullBook(stored) ? stored : null;
  if (!isFullBook(base)) return null;
  const upd = new Map<string, PriceBookItem>();
  for (const e of stored.items) if (isObj(e)) upd.set(String(e.id), e);
  const removed = new Set(stored.removed.map(String));
  const inBase = new Set<string>();
  const items: PriceBookItem[] = [];
  for (const e of base.items) {
    const id = String(e.id);
    inBase.add(id);
    const n = upd.get(id);
    if (n) items.push(n);
    else if (!removed.has(id)) items.push(e);
  }
  for (const e of stored.items) {
    if (isObj(e) && !inBase.has(String(e.id))) items.push(e);
  }
  return {
    v: items.some((i) => i.variants !== undefined) ? 2 : 1,
    items,
    modifierGroups: base.modifierGroups,
    categories: base.categories,
  };
}

/** A price-book row as readers use it: the materialised book of `revision`. */
export interface PriceBookRow {
  revision: number;
  publishedAt: Date;
  pricing: PriceBook;
}

type MenuRevisionReader = {
  menuRevision: {
    findUnique(args: {
      where: { businessId_revision: { businessId: string; revision: number } };
      select: {
        revision: true;
        publishedAt: true;
        pricing: true;
        baseRevision: true;
      };
    }): Promise<{
      revision: number;
      publishedAt: Date;
      pricing: unknown;
      baseRevision: number | null;
    } | null>;
  };
};

/**
 * The price book of `revision` (v1, v2 or v3 stored), materialised; `null`
 * when the revision isn't kept (or a delta's base is gone). Two primary-key
 * reads at most, both of this business: the row, and for a delta its base.
 * Every reader of a stored book goes through this (or
 * `materialisePriceBook`), never `pricing` directly.
 */
export async function readPriceBookRow(
  db: MenuRevisionReader,
  businessId: string,
  revision: number,
): Promise<PriceBookRow | null> {
  const select = {
    revision: true,
    publishedAt: true,
    pricing: true,
    baseRevision: true,
  } as const;
  const row = await db.menuRevision.findUnique({
    where: { businessId_revision: { businessId, revision } },
    select,
  });
  if (!row) return null;
  let base: unknown;
  if (row.baseRevision !== null && row.baseRevision !== undefined) {
    const b = await db.menuRevision.findUnique({
      where: {
        businessId_revision: { businessId, revision: row.baseRevision },
      },
      select,
    });
    // A base is always a full book; anything else is not materialised.
    base = b && (b.baseRevision ?? null) === null ? b.pricing : undefined;
  }
  const pricing = materialisePriceBook(row.pricing, base);
  return pricing
    ? { revision: row.revision, publishedAt: row.publishedAt, pricing }
    : null;
}

/** `readPriceBookRow`'s book only. */
export async function readPriceBook(
  db: MenuRevisionReader,
  businessId: string,
  revision: number,
): Promise<PriceBook | null> {
  return (await readPriceBookRow(db, businessId, revision))?.pricing ?? null;
}

/**
 * Catalog-write scale (RX-17b, after #345): write the price book row of
 * `revision` from the row of `previous` with only the entries of `itemIds`
 * replaced by `items` (the book entries those items have now; an id of
 * `itemIds` without one left the menu). The book's `modifierGroups` and
 * `categories` are carried over, so the caller only uses this when they did
 * not change.
 *
 * Normally ONE statement writes a v3 delta, touching only the previous
 * row's delta (never a full book): that delta (empty when `previous` is
 * itself a full book, which then becomes the base) with those entries
 * replaced, appended, or recorded as removed. When the delta would pass its
 * size limit (`PRICE_BOOK_DELTA_MAX_BYTES`, and the base's stored size), a
 * second statement writes the full book instead, built in the database from
 * the base and the delta (the new base; no full menu read).
 *
 * Returns false (nothing written; the caller then writes the full book)
 * when `previous` has no row (pruned, or a head that never had one), its
 * base row is gone or isn't a full book, or the previous delta isn't a v3
 * one.
 *
 * Materialised, the row is the same pricing as `priceBookOf` of the full
 * effective menu (readers find items by id; only the array order of new
 * items may differ).
 */
export async function recordMenuRevisionPatch(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  businessId: string,
  revision: number,
  previous: number,
  itemIds: readonly string[],
  items: readonly PriceBookItem[],
  changedItemIds?: readonly string[] | null,
): Promise<boolean> {
  const ids = [...new Set(itemIds)];
  const wanted = new Set(ids);
  // One entry per id (the first, as pricing's lookup takes the first).
  const seen = new Set<string>();
  const entries = JSON.stringify(
    items.filter((i) => wanted.has(i.id) && !seen.has(i.id) && seen.add(i.id)),
  );
  const changes = changesJson(changedItemIds);
  const ctes = deltaCtes(businessId, previous, ids, entries);
  const n = await tx.$executeRaw`
    WITH ${ctes}
    INSERT INTO "menu_revisions" ("business_id", "revision", "published_at", "pricing", "changes", "base_revision")
    SELECT ${businessId}, ${revision}, (now() AT TIME ZONE 'UTC'), book.pricing, ${changes}::jsonb, book.base
      FROM book
     WHERE octet_length(book.pricing::text)
           <= LEAST(${PRICE_BOOK_DELTA_MAX_BYTES}::int,
                    GREATEST(book.base_bytes, ${PRICE_BOOK_DELTA_MIN_BYTES}::int))
    ON CONFLICT ("business_id", "revision") DO NOTHING
  `;
  if (n === 1) return true;
  // Over the limit (or nothing to patch: then this writes nothing either).
  const m = await tx.$executeRaw`
    WITH ${ctes}, basebook AS (
      SELECT b."pricing" FROM "menu_revisions" b, src
       WHERE b."business_id" = ${businessId} AND b."revision" = src.base
         AND b."base_revision" IS NULL
    ), baseitems AS (
      SELECT be.e, be.e->>'id' AS id, be.o
        FROM basebook, jsonb_array_elements(basebook."pricing"->'items') WITH ORDINALITY AS be(e, o)
    ), upd AS (
      SELECT merged.e, merged.e->>'id' AS id, merged.o FROM merged
    ), items AS (
      SELECT COALESCE(upd.e, baseitems.e) AS e, baseitems.o AS o
        FROM baseitems LEFT JOIN upd ON upd.id = baseitems.id
       WHERE upd.e IS NOT NULL
          OR NOT EXISTS (SELECT 1 FROM removed WHERE removed.id = baseitems.id)
      UNION ALL
      SELECT upd.e, 2000000000 + upd.o FROM upd
       WHERE NOT EXISTS (SELECT 1 FROM baseitems WHERE baseitems.id = upd.id)
    )
    INSERT INTO "menu_revisions" ("business_id", "revision", "published_at", "pricing", "changes", "base_revision")
    SELECT ${businessId}, ${revision}, (now() AT TIME ZONE 'UTC'),
           jsonb_build_object(
             'v', CASE WHEN EXISTS (SELECT 1 FROM items WHERE items.e ? 'variants') THEN 2 ELSE 1 END,
             'items', COALESCE((SELECT jsonb_agg(items.e ORDER BY items.o) FROM items), '[]'::jsonb),
             'modifierGroups', basebook."pricing"->'modifierGroups',
             'categories', basebook."pricing"->'categories'),
           ${changes}::jsonb, NULL
      FROM basebook
     -- A base of another shape is never carried over: the caller writes the
     -- full book.
     WHERE basebook."pricing" ? 'items' AND basebook."pricing" ? 'modifierGroups'
       AND basebook."pricing" ? 'categories'
    ON CONFLICT ("business_id", "revision") DO NOTHING
  `;
  return m === 1;
}

/**
 * The common part of `recordMenuRevisionPatch`'s statements: `src` (the
 * base revision, its stored size, the previous delta), `merged` (the new
 * delta's entries in order), `removed` (its removed ids) and `book` (the
 * new delta). `prev.delta` reads `pricing` only for a delta row, and
 * `pg_column_size` reads a toasted value's stored size without fetching
 * it, so a full previous book (the base) is never detoasted here.
 */
function deltaCtes(
  businessId: string,
  previous: number,
  ids: string[],
  entries: string,
): Prisma.Sql {
  return Prisma.sql`prev AS (
      SELECT p."revision", p."base_revision",
             CASE WHEN p."base_revision" IS NULL THEN NULL ELSE p."pricing" END AS delta
        FROM "menu_revisions" p
       WHERE p."business_id" = ${businessId} AND p."revision" = ${previous}
    ), src AS (
      SELECT b."revision" AS base, prev.delta, pg_column_size(b."pricing") AS base_bytes
        FROM prev
        JOIN "menu_revisions" b
          ON b."business_id" = ${businessId}
         AND b."revision" = COALESCE(prev."base_revision", prev."revision")
         AND b."base_revision" IS NULL
       WHERE prev.delta IS NULL
          OR (prev.delta->>'v' = '3'
              AND jsonb_typeof(prev.delta->'items') = 'array'
              AND jsonb_typeof(prev.delta->'removed') = 'array')
    ), old AS (
      SELECT e, o FROM src, jsonb_array_elements(COALESCE(src.delta->'items', '[]'::jsonb)) WITH ORDINALITY AS t(e, o)
    ), nw AS (
      SELECT n, n->>'id' AS id, o FROM jsonb_array_elements(${entries}::jsonb) WITH ORDINALITY AS u(n, o)
    ), merged AS (
      SELECT COALESCE(nw.n, old.e) AS e, old.o AS o
        FROM old LEFT JOIN nw ON nw.id = old.e->>'id'
       WHERE nw.n IS NOT NULL OR NOT ((old.e->>'id') = ANY(${ids}::text[]))
      UNION ALL
      SELECT nw.n, 1000000000 + nw.o FROM nw
       WHERE NOT EXISTS (SELECT 1 FROM old WHERE old.e->>'id' = nw.id)
    ), removed AS (
      SELECT x.r AS id
        FROM src, jsonb_array_elements_text(COALESCE(src.delta->'removed', '[]'::jsonb)) AS x(r)
       WHERE NOT EXISTS (SELECT 1 FROM nw WHERE nw.id = x.r)
      UNION
      SELECT y.i FROM src, unnest(${ids}::text[]) AS y(i)
       WHERE NOT EXISTS (SELECT 1 FROM nw WHERE nw.id = y.i)
    ), book AS (
      SELECT src.base, src.base_bytes,
             jsonb_build_object(
               'v', 3,
               'base', src.base,
               'items', COALESCE((SELECT jsonb_agg(merged.e ORDER BY merged.o) FROM merged), '[]'::jsonb),
               'removed', COALESCE((SELECT jsonb_agg(removed.id ORDER BY removed.id) FROM removed), '[]'::jsonb)
             ) AS pricing
        FROM src
    )`;
}

/**
 * Write the price book row of `revision`. Call it inside the transaction that
 * moved `menu_items.revision` to that number. Revisions only grow under the
 * menu row lock; a business with several legacy menu rows (franchise) can
 * repeat a number, and then the first row written for it is kept.
 */
export async function recordMenuRevision(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  businessId: string,
  revision: number,
  menuData: unknown,
  /**
   * RX-17 (delta catalog): the item wire ids this revision changed. Absent
   * or null = not recorded: a device asking for changes across this
   * revision refetches the full menu. Over `CATALOG_DELTA_MAX_ITEMS` ids is
   * stored as not recorded too (the delta would be as big as the menu).
   */
  changedItemIds?: readonly string[] | null,
): Promise<void> {
  const pricing = JSON.stringify(priceBookOf(menuData));
  const changes = changesJson(changedItemIds);
  // UTC explicitly (OFF-04): the column has no time zone and Prisma reads it
  // as UTC, while its DEFAULT CURRENT_TIMESTAMP is the session's local time.
  await tx.$executeRaw`
    INSERT INTO "menu_revisions" ("business_id", "revision", "published_at", "pricing", "changes")
    VALUES (${businessId}, ${revision}, (now() AT TIME ZONE 'UTC'), ${pricing}::jsonb, ${changes}::jsonb)
    ON CONFLICT ("business_id", "revision") DO NOTHING
  `;
}
