import type { BusinessId } from '@ocopus/domain';
import {
  DISH_LIKED_MIN_RATING,
  averageStars,
  catalogItemNeedsPrice,
  likedPercent,
  wireItemHasVariants,
  menuNameTranslations,
} from '@ocopus/domain';
import { resolveAttachedModifierGroups } from 'src/lib/common/utils/item-modifier-groups.util';
import { publicTranslations } from 'src/lib/menu/menu-name-translations';
import {
  emptyMenuResponse,
  guestMenu,
  readGuestMenu,
} from 'src/modules/catalog';
import type { MenuResponse } from 'src/modules/menu';
import type { PrismaService } from 'src/modules/prisma';
import {
  publicStockOf,
  withPublicStock,
  type CartStockGate,
} from './customer-cart-pricing';

/** The business columns the public menu reads. */
export interface PublicMenuBusiness {
  id: string;
  settings: unknown;
  enabledFeatures?: string[] | null;
}

export interface PublicMenuDeps {
  prisma: Pick<PrismaService, '$queryRaw' | '$executeRaw' | 'menuItemReview'>;
  stockGate?: CartStockGate;
}

/** One dish as guest pages get it (the online menu's item shape). */
export type PublicMenuItem = Record<string, unknown> & {
  id: string;
  isAvailable: boolean;
};

export interface PublicMenuCategory {
  id: string;
  name: string;
  description?: string;
  image?: string;
  items: PublicMenuItem[];
  [k: string]: unknown;
}

type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Loose[] =>
  Array.isArray(v) ? v.filter(isObj) : [];

/** A numeric string as the number it stands for (older menus store "120"). */
const money = (v: unknown): unknown =>
  typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
    ? Number(v)
    : v;

/** Drops `undefined` values (so JSON and rows project to the same keys). */
function defined<T extends Loose>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

// ── The guest projection (CAT-5) ────────────────────────────────────────
//
// What a diner may see of the catalog, and nothing else: whitelisted fields
// only, built from the catalog rows. Never a
// cost (`foodCost`), recipe, tax code, barcode/SKU, MRP, commission, staff,
// row version or timestamp: `guest-menu-projection.spec.ts` holds that.

/** One option of a list or group, as a diner sees it. */
export function guestOption(raw: unknown): Loose | null {
  if (!isObj(raw) || typeof raw.id !== 'string') return null;
  const translations = menuNameTranslations(raw.translations);
  return defined({
    id: raw.id,
    name: raw.name,
    price: money(raw.price ?? 0),
    isDefault: raw.isDefault === true,
    isAvailable: raw.isAvailable !== false,
    ...(translations && { translations }),
  });
}

const guestOptions = (v: unknown): Loose[] =>
  objects(v).flatMap((o) => {
    const g = guestOption(o);
    return g ? [g] : [];
  });

/**
 * An item's own lists: sizes, spice levels and add-ons (options), the
 * preparation choices and the removals (names; a legacy removal stored as
 * an option object counts by its name, as the rows store it). Null when
 * there are none.
 */
export function guestModifiers(raw: unknown): Loose | null {
  if (!isObj(raw)) return null;
  const out: Loose = {};
  for (const slot of ['sizes', 'spiceLevels', 'addOns'] as const) {
    if (Array.isArray(raw[slot])) out[slot] = guestOptions(raw[slot]);
  }
  for (const key of ['preparation', 'removals'] as const) {
    if (!Array.isArray(raw[key])) continue;
    out[key] = (raw[key] as unknown[]).flatMap((x) =>
      typeof x === 'string'
        ? [x]
        : isObj(x) && typeof x.name === 'string' && x.name
          ? [x.name]
          : [],
    );
  }
  return Object.keys(out).length ? out : null;
}

/** An attached library group, as a diner sees it. */
export function guestGroup(raw: unknown): Loose | null {
  if (!isObj(raw) || typeof raw.id !== 'string') return null;
  const translations = menuNameTranslations(raw.translations);
  return defined({
    id: raw.id,
    name: raw.name,
    ...(translations && { translations }),
    required: raw.required === true,
    multiSelect: raw.multiSelect === true,
    minSelections:
      typeof raw.minSelections === 'number' ? raw.minSelections : undefined,
    maxSelections:
      typeof raw.maxSelections === 'number' ? raw.maxSelections : undefined,
    options: guestOptions(raw.options),
  });
}

/** One dish, as every guest menu shows it (no ratings, no stock). */
function guestItem(item: Loose, menuGroups: unknown): PublicMenuItem {
  return {
    id: item.id as string,
    name: item.name,
    description: item.description,
    // i18n PR 4: the dish in Hindi / Marathi (guest's language).
    ...publicTranslations(item.translations),
    price: money(item.price),
    image: item.image,
    // The catalog writes `isVegetarian`; older menus carry `isVeg`.
    isVeg: item.isVegetarian ?? item.isVeg ?? null,
    modifiers: guestModifiers(item.modifiers),
    // Attached library groups, in the item's order (BE-43).
    modifierGroups: resolveAttachedModifierGroups(
      item as never,
      menuGroups as never,
    ).flatMap((g) => {
      const p = guestGroup(g);
      return p ? [p] : [];
    }),
    tags: Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === 'string')
      : [],
    // CAT-9: guest pages can't pick a variant yet, so an item sold by
    // variant shows as unavailable (the cart refuses it: variant_required).
    isAvailable: item.isAvailable !== false && !wireItemHasVariants(item),
  };
}

const guestCategory = (cat: Loose) => ({
  id: cat.id as string,
  name: cat.name as string,
  description: cat.description as string | undefined,
  ...publicTranslations(cat.translations),
  image: cat.image as string | undefined,
});

/** Available first, the menu's order kept within each group. */
const availableFirst = (a: PublicMenuItem, b: PublicMenuItem) =>
  Number(b.isAvailable) - Number(a.isAvailable);

type StockView = Awaited<ReturnType<typeof publicStockOf>>;

export interface DishRating {
  avgRating: number | null;
  reviewCount: number;
  likedPercent: number | null;
}

/**
 * The online / browse menu from a catalog menu (pure): active categories
 * with their dishes, sold-out dishes kept and flagged (BE-OO-17), stock,
 * ratings. Empty categories are dropped.
 */
export function publicMenuCategories(
  menu: Pick<MenuResponse, 'categories' | 'items' | 'modifierGroups'>,
  opts: {
    ratings?: ReadonlyMap<string, DishRating>;
    stock?: StockView;
    onlyItemId?: string;
  } = {},
): PublicMenuCategory[] {
  // RX-71: an item waiting for its first price isn't on any guest menu.
  const all = objects(menu.items).filter((i) => !catalogItemNeedsPrice(i));
  const items =
    opts.onlyItemId === undefined
      ? all
      : all.filter((i) => i.id === opts.onlyItemId);
  return objects(menu.categories)
    .filter((cat) => cat.isActive !== false)
    .map((cat) => ({
      ...guestCategory(cat),
      items: items
        .filter((item) => item.categoryId === cat.id)
        .map((item) => ({
          ...guestItem(item, menu.modifierGroups),
          ...(opts.ratings?.get(item.id as string) ?? {
            avgRating: null,
            reviewCount: 0,
            likedPercent: null,
          }),
        }))
        // Stock-based sold-out (auto-86), when inventory drives online.
        .map((item) => withPublicStock(item, opts.stock ?? null))
        .sort(availableFirst),
    }))
    .filter((cat) => cat.items.length > 0);
}

/**
 * The QR table menu from a catalog menu (pure): the online menu's dish
 * shape plus `categoryId`, no ratings.
 */
export function qrMenuCategories(
  menu: Pick<MenuResponse, 'categories' | 'items' | 'modifierGroups'>,
  stock?: StockView,
): PublicMenuCategory[] {
  const items = objects(menu.items)
    // RX-71: an item waiting for its first price isn't on the menu at all.
    .filter((item) => !catalogItemNeedsPrice(item))
    // Sold-out items stay, flagged (BE-OO-17); place still refuses them.
    .map((item) => ({
      ...guestItem(item, menu.modifierGroups),
      categoryId: item.categoryId,
    }))
    // Stock-based sold-out (auto-86), when inventory drives QR.
    .map((item) => withPublicStock(item, stock ?? null));
  return objects(menu.categories)
    .filter((cat) => cat.isActive !== false)
    .map((cat) => ({
      ...guestCategory(cat),
      items: items
        .filter((item) => item.categoryId === cat.id)
        .sort(availableFirst),
    }))
    .filter((cat) => cat.items.length > 0);
}

/**
 * The catalog a guest menu is projected from (CAT-5): the rows (one
 * statement, the full menu through the guest cache).
 */
export async function loadGuestMenu(
  prisma: PublicMenuDeps['prisma'],
  businessId: BusinessId,
  opts: { itemId?: string } = {},
): Promise<MenuResponse> {
  if (opts.itemId === undefined) return guestMenu(prisma, businessId);
  const r = await readGuestMenu(prisma, businessId, { itemId: opts.itemId });
  return r.menu ?? emptyMenuResponse();
}

/**
 * The public menu of one business (online menu, browse menu, dish page):
 * the catalog read (one statement) and the dish ratings (one query), then
 * the pure projection. Hindi / Marathi names (i18n PR 4) ride along.
 *
 * Tenant safety: every read is keyed on `business.id`, which the caller
 * resolved from the slug. `onlyItemId` (the dish page) narrows the read,
 * the projection and the rating query to that one dish.
 */
export async function projectPublicMenu(
  deps: PublicMenuDeps,
  business: PublicMenuBusiness,
  onlyItemId?: string,
): Promise<{ categories: PublicMenuCategory[] }> {
  const menu = await loadGuestMenu(deps.prisma, business.id, {
    itemId: onlyItemId,
  });
  const items =
    onlyItemId === undefined
      ? menu.items
      : menu.items.filter((item) => item?.id === onlyItemId);
  if (items.length === 0) return { categories: [] };

  // Per-item rating aggregates, keyed by menu-item id: avg + count over
  // stars and thumbs (stored 5/1), and "liked %" (CX8: 4+ = liked). Hidden
  // ratings never count. One query: grouped by item and rating.
  const ratingRows = await deps.prisma.menuItemReview.groupBy({
    by: ['menuItemId', 'rating'],
    where: {
      businessId: business.id,
      hiddenAt: null,
      ...(onlyItemId !== undefined && { menuItemId: onlyItemId }),
    },
    _count: { _all: true },
  });
  const sums = new Map<string, { sum: number; count: number; liked: number }>();
  for (const r of ratingRows) {
    const n = r._count._all;
    const agg = sums.get(r.menuItemId) ?? { sum: 0, count: 0, liked: 0 };
    agg.sum += r.rating * n;
    agg.count += n;
    if (r.rating >= DISH_LIKED_MIN_RATING) agg.liked += n;
    sums.set(r.menuItemId, agg);
  }
  const ratings = new Map<string, DishRating>(
    [...sums].map(([id, a]) => [
      id,
      {
        avgRating: averageStars(a.sum, a.count),
        reviewCount: a.count,
        likedPercent: likedPercent(a.liked, a.count),
      },
    ]),
  );

  const stock = await publicStockOf(deps.stockGate, business, 'online');
  return {
    categories: publicMenuCategories(menu, { ratings, stock, onlyItemId }),
  };
}
