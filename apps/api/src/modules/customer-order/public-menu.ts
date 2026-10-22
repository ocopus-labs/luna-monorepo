import {
  DISH_LIKED_MIN_RATING,
  averageStars,
  likedPercent,
} from '@ocopus/domain';
import { resolveAttachedModifierGroups } from 'src/lib/common/utils/item-modifier-groups.util';
import { publicTranslations } from 'src/lib/menu/menu-name-translations';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  publicStockOf,
  withPublicStock,
  type CartStockGate,
} from './customer-cart-pricing';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the stored menu is a JSON document */

/** The business columns the public menu reads. */
export interface PublicMenuBusiness {
  id: string;
  settings: unknown;
  enabledFeatures?: string[] | null;
}

export interface PublicMenuDeps {
  prisma: Pick<PrismaService, 'menuItem' | 'menuItemReview'>;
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

/**
 * The public menu of one business (online menu, browse menu, dish page):
 * active categories with their dishes, sold-out dishes kept and flagged
 * (BE-OO-17), stock applied when inventory drives online availability,
 * dish rating aggregates, Hindi / Marathi names (i18n PR 4). Empty
 * categories are dropped.
 *
 * Tenant safety: every read is keyed on `business.id`, which the caller
 * resolved from the slug. `onlyItemId` (the dish page) narrows the
 * projection and the rating query to that one dish.
 */
export async function projectPublicMenu(
  deps: PublicMenuDeps,
  business: PublicMenuBusiness,
  onlyItemId?: string,
): Promise<{ categories: PublicMenuCategory[] }> {
  const menuData = await deps.prisma.menuItem.findFirst({
    where: { restaurantId: business.id },
    orderBy: { createdAt: 'asc' },
    select: { categories: true },
  });

  if (!menuData) {
    return { categories: [] };
  }

  const data = menuData.categories as unknown as {
    categories: any[];
    items: any[];
    modifierGroups?: any[];
  };
  const cats = data?.categories || [];
  // Sold-out items stay on the menu, flagged, so the storefront can show
  // them as sold out (BE-OO-17); checkout still refuses them.
  const allItems: any[] = data?.items || [];
  const items =
    onlyItemId === undefined
      ? allItems
      : allItems.filter((item: any) => item?.id === onlyItemId);
  if (onlyItemId !== undefined && items.length === 0) {
    return { categories: [] };
  }

  // Per-item rating aggregates, keyed by menu-item id: avg + count over
  // stars and thumbs (stored 5/1), and "liked %" (CX8: 4+ = liked). Hidden
  // ratings never count. One query: grouped by item and rating.
  const ratingRows = await deps.prisma.menuItemReview.groupBy({
    by: ['menuItemId', 'rating'],
    where: {
      restaurantId: business.id,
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
  const ratingMap = new Map(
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
  const categories = cats
    .filter((cat: any) => cat.isActive !== false)
    .map((cat: any) => ({
      id: cat.id,
      name: cat.name,
      description: cat.description,
      ...publicTranslations(cat.translations),
      image: cat.image,
      items: items
        .filter((item: any) => item.categoryId === cat.id)
        .map((item: any) => ({
          id: item.id,
          name: item.name,
          description: item.description,
          // i18n PR 4: the dish in Hindi / Marathi (guest's language).
          ...publicTranslations(item.translations),
          price: item.price,
          image: item.image,
          // The catalog writes `isVegetarian`; older menus carry `isVeg`.
          isVeg: item.isVegetarian ?? item.isVeg ?? null,
          modifiers: item.modifiers || null,
          // Attached library groups, in the item's order (BE-43).
          modifierGroups: resolveAttachedModifierGroups(
            item,
            data?.modifierGroups,
          ),
          tags: item.tags || [],
          isAvailable: item.isAvailable !== false,
          ...(ratingMap.get(item.id) ?? {
            avgRating: null,
            reviewCount: 0,
            likedPercent: null,
          }),
        }))
        // Stock-based sold-out (auto-86), when inventory drives online.
        .map((item: any) => withPublicStock(item, stock))
        // Available first, the menu's order kept within each group.
        .sort(
          (a: any, b: any) => Number(b.isAvailable) - Number(a.isAvailable),
        ),
    }))
    .filter((cat: any) => cat.items.length > 0);

  return { categories };
}
