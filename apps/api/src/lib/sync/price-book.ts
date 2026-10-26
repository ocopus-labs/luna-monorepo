import type { Prisma } from '@prisma/client';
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
 * Catalog-write scale (after RX-17): write the price book row of `revision`
 * as the book of `previous` with only the entries of `itemIds` replaced, in
 * ONE statement that patches the stored book in the database (no full menu
 * read, no full book through the API process). `items` are the book entries
 * those items have now (an id of `itemIds` without one left the menu). An
 * entry keeps its position; a new item goes last. `modifierGroups` and
 * `categories` are carried over: the caller only uses this when they did
 * not change. `v` is 2 when any item of the result has variants, as
 * `priceBookOf` decides it.
 *
 * Readers find items by id (`PricingMenu`), so the book is the same pricing
 * as `priceBookOf` of the full effective menu; only the array order of new
 * items may differ. Returns false (nothing written) when `previous` has no
 * row (pruned, or a business whose head never had one): the caller then
 * writes the full book.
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
  const entries = JSON.stringify(items.filter((i) => wanted.has(i.id)));
  const changes = changesJson(changedItemIds);
  const n = await tx.$executeRaw`
    WITH prev AS (
      SELECT pricing FROM "menu_revisions"
       WHERE "business_id" = ${businessId} AND "revision" = ${previous}
    ), old AS (
      SELECT e, o FROM prev, jsonb_array_elements(prev.pricing->'items') WITH ORDINALITY AS t(e, o)
    ), nw AS (
      SELECT n, n->>'id' AS id, o FROM jsonb_array_elements(${entries}::jsonb) WITH ORDINALITY AS u(n, o)
    ), merged AS (
      SELECT COALESCE(nw.n, old.e) AS e, old.o AS o
        FROM old LEFT JOIN nw ON nw.id = old.e->>'id'
       WHERE nw.n IS NOT NULL OR NOT ((old.e->>'id') = ANY(${ids}::text[]))
      UNION ALL
      SELECT nw.n, 1000000000 + nw.o FROM nw
       WHERE NOT EXISTS (SELECT 1 FROM old WHERE old.e->>'id' = nw.id)
    )
    INSERT INTO "menu_revisions" ("business_id", "revision", "published_at", "pricing", "changes")
    SELECT ${businessId}, ${revision}, (now() AT TIME ZONE 'UTC'),
           jsonb_build_object(
             'v', CASE WHEN EXISTS (SELECT 1 FROM merged WHERE merged.e ? 'variants') THEN 2 ELSE 1 END,
             'items', COALESCE((SELECT jsonb_agg(merged.e ORDER BY merged.o) FROM merged), '[]'::jsonb),
             'modifierGroups', prev.pricing->'modifierGroups',
             'categories', prev.pricing->'categories'),
           ${changes}::jsonb
      FROM prev
     -- A previous book of another shape is never carried over: the caller
     -- writes the full one.
     WHERE prev.pricing ? 'items' AND prev.pricing ? 'modifierGroups'
       AND prev.pricing ? 'categories'
    ON CONFLICT ("business_id", "revision") DO NOTHING
  `;
  return n === 1;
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
