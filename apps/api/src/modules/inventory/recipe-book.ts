import { Prisma } from '@prisma/client';
import type { RecipeMode } from '@ocopus/domain';
import {
  dec,
  type RecipeBook,
  type RecipeInput,
  type RecipeLineInput,
} from 'src/lib/inventory';

/**
 * Loading recipes for the consumption walk, costing and availability. Always
 * tenant-scoped: every query filters `restaurantId`, and the composite FKs
 * mean a recipe line can only name this tenant's ingredient anyway.
 */

type Db = Pick<Prisma.TransactionClient, 'recipe'>;

export const RECIPE_LINE_INCLUDE = {
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      inventoryItem: {
        select: {
          id: true,
          name: true,
          kind: true,
          baseUnit: true,
          displayUnit: true,
          yieldPct: true,
          trackStock: true,
          gatesAvailability: true,
          stockBase: true,
          avgCostBase: true,
          isActive: true,
          units: { select: { name: true, factorBase: true } },
        },
      },
    },
  },
} satisfies Prisma.RecipeInclude;

export type LoadedRecipe = Prisma.RecipeGetPayload<{
  include: typeof RECIPE_LINE_INCLUDE;
}>;

export type LoadedLine = LoadedRecipe['lines'][number];

/** Effective yield of a line: its override, else the ingredient's. */
export function effectiveYield(line: LoadedLine): Prisma.Decimal {
  return dec(line.yieldPctOverride ?? line.inventoryItem.yieldPct);
}

export function toRecipeInput(r: LoadedRecipe): RecipeInput {
  return {
    id: r.id,
    version: r.version,
    mode: r.mode as RecipeMode,
    scaleFactor: r.scaleFactor,
    lines: r.lines.map((l): RecipeLineInput => ({
      inventoryItemId: l.inventoryItemId,
      qtyBase: l.qtyBase,
      yieldPct: effectiveYield(l),
      trackStock: l.inventoryItem.trackStock,
    })),
  };
}

/**
 * Catalog recipes for these menu items (base + their own options) and these
 * library option ids. `null` loads every catalog recipe of the business.
 */
export async function loadCatalogRecipes(
  db: Db,
  restaurantId: string,
  scope: {
    menuItemIds: readonly string[];
    optionIds: readonly string[];
  } | null,
): Promise<LoadedRecipe[]> {
  const where: Prisma.RecipeWhereInput = {
    restaurantId,
    ownerType: { in: ['catalog_item', 'catalog_option'] },
  };
  if (scope) {
    if (scope.menuItemIds.length === 0 && scope.optionIds.length === 0)
      return [];
    where.OR = [
      ...(scope.menuItemIds.length
        ? [{ menuItemId: { in: [...scope.menuItemIds] } }]
        : []),
      ...(scope.optionIds.length
        ? [{ menuItemId: null, optionId: { in: [...scope.optionIds] } }]
        : []),
    ];
  }
  return db.recipe.findMany({ where, include: RECIPE_LINE_INCLUDE });
}

/** Index loaded recipes into the lookups the pure walk reads. */
export function recipeBookOf(recipes: readonly LoadedRecipe[]): RecipeBook & {
  baseRecipe(menuItemId: string): LoadedRecipe | undefined;
  optionRecipe(menuItemId: string, optionId: string): LoadedRecipe | undefined;
} {
  const base = new Map<string, LoadedRecipe>();
  const own = new Map<string, LoadedRecipe>();
  const library = new Map<string, LoadedRecipe>();
  for (const r of recipes) {
    if (r.ownerType === 'catalog_item' && r.menuItemId && !r.optionId) {
      base.set(r.menuItemId, r);
    } else if (r.ownerType === 'catalog_option' && r.optionId) {
      if (r.menuItemId) own.set(`${r.menuItemId}\u0000${r.optionId}`, r);
      else library.set(r.optionId, r);
    }
  }
  const cache = new Map<string, RecipeInput>();
  const input = (r: LoadedRecipe | undefined) => {
    if (!r) return undefined;
    let v = cache.get(r.id);
    if (!v) {
      v = toRecipeInput(r);
      cache.set(r.id, v);
    }
    return v;
  };
  const optionRecipe = (menuItemId: string, optionId: string) =>
    own.get(`${menuItemId}\u0000${optionId}`) ?? library.get(optionId);
  return {
    base: (id) => input(base.get(id)),
    option: (itemId, optionId) => input(optionRecipe(itemId, optionId)),
    baseRecipe: (id) => base.get(id),
    optionRecipe,
  };
}
