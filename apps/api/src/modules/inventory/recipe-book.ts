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
 * tenant-scoped: every query filters `businessId`, and the composite FKs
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

/**
 * What the consumption walk and the availability restate read: the recipe
 * and its lines' ingredients, without the ingredient units (costing and the
 * recipe screens need those; stock moves in base units). One statement
 * fewer than {@link RECIPE_LINE_INCLUDE}.
 */
export const RECIPE_STOCK_INCLUDE = {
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
        },
      },
    },
  },
} satisfies Prisma.RecipeInclude;

/** A recipe as {@link RECIPE_STOCK_INCLUDE} loads it ({@link LoadedRecipe} is one too). */
export type StockRecipe = Prisma.RecipeGetPayload<{
  include: typeof RECIPE_STOCK_INCLUDE;
}>;

/** Effective yield of a line: its override, else the ingredient's. */
export function effectiveYield(line: {
  yieldPctOverride: Prisma.Decimal | null;
  inventoryItem: { yieldPct: Prisma.Decimal };
}): Prisma.Decimal {
  return dec(line.yieldPctOverride ?? line.inventoryItem.yieldPct);
}

/**
 * Pricing v4 simple stock: a product's (or variant's) **own stock** link:
 * one line, 1 pc of a piece-counted `retail` item (sold as it is bought).
 * The variant generator, the items import and brand variants write exactly
 * this; anything else is a recipe, which only full inventory consumes.
 */
export function isOwnStockRecipe(r: StockRecipe): boolean {
  if (r.lines.length !== 1) return false;
  const [line] = r.lines;
  return (
    line.inventoryItem.kind === 'retail' &&
    line.inventoryItem.baseUnit === 'pc' &&
    dec(line.qtyBase).equals(1)
  );
}

/**
 * The recipes a sale consumes: every one with full inventory (`full`);
 * with simple stock only, only own-stock links (1 per unit sold).
 */
export function consumingRecipes<R extends StockRecipe>(
  flags: { full: boolean },
  recipes: readonly R[],
): readonly R[] {
  return flags.full ? recipes : recipes.filter(isOwnStockRecipe);
}

export function toRecipeInput(r: StockRecipe): RecipeInput {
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
 * Which catalog recipes to load: every recipe of `menuItemIds` (base and own
 * options), the library recipes of `optionIds`, and for `itemOptions` only
 * the listed own-option recipes of each item plus that item's base recipe
 * (an option's state reads the base's "Stop selling when out", and a scale
 * option is the base × its factor).
 */
export interface CatalogRecipeScope {
  menuItemIds: readonly string[];
  optionIds: readonly string[];
  itemOptions?: ReadonlyMap<string, readonly string[]>;
}

const CATALOG_OWNER_TYPES = ['catalog_item', 'catalog_option'];

function scopeIsEmpty(scope: CatalogRecipeScope): boolean {
  return (
    scope.menuItemIds.length === 0 &&
    scope.optionIds.length === 0 &&
    !scope.itemOptions?.size
  );
}

/** The `where` of {@link loadCatalogRecipes}; `null` = the whole business. */
export function catalogRecipeWhere(
  businessId: string,
  scope: CatalogRecipeScope | null,
): Prisma.RecipeWhereInput {
  const where: Prisma.RecipeWhereInput = {
    businessId,
    ownerType: { in: CATALOG_OWNER_TYPES },
  };
  if (scope) {
    const itemOptions = [...(scope.itemOptions?.entries() ?? [])];
    where.OR = [
      ...(scope.menuItemIds.length
        ? [{ menuItemId: { in: [...scope.menuItemIds] } }]
        : []),
      ...(scope.optionIds.length
        ? [{ menuItemId: null, optionId: { in: [...scope.optionIds] } }]
        : []),
      ...(itemOptions.length
        ? [
            {
              menuItemId: { in: itemOptions.map(([id]) => id) },
              optionId: null,
            },
          ]
        : []),
      ...itemOptions.map(([menuItemId, optionIds]) => ({
        menuItemId,
        optionId: { in: [...optionIds] },
      })),
    ];
  }
  return where;
}

/** Pure twin of {@link catalogRecipeWhere} for an already loaded recipe. */
export function inCatalogRecipeScope(
  r: Pick<StockRecipe, 'ownerType' | 'menuItemId' | 'optionId'>,
  scope: CatalogRecipeScope,
): boolean {
  if (!CATALOG_OWNER_TYPES.includes(r.ownerType)) return false;
  if (r.menuItemId == null) {
    return r.optionId != null && scope.optionIds.includes(r.optionId);
  }
  if (scope.menuItemIds.includes(r.menuItemId)) return true;
  const own = scope.itemOptions?.get(r.menuItemId);
  if (!own) return false;
  return r.optionId == null || own.includes(r.optionId);
}

/**
 * Catalog recipes for these menu items (base + their own options) and these
 * library option ids (see {@link CatalogRecipeScope}). `null` loads every
 * catalog recipe of the business.
 */
export async function loadCatalogRecipes(
  db: Db,
  businessId: string,
  scope: CatalogRecipeScope | null,
): Promise<LoadedRecipe[]> {
  if (scope && scopeIsEmpty(scope)) return [];
  if (!scope) {
    return allRecipesPaged((page) =>
      db.recipe.findMany({
        ...page,
        where: { ...catalogRecipeWhere(businessId, null), ...page.where },
        include: RECIPE_LINE_INCLUDE,
      }),
    );
  }
  return db.recipe.findMany({
    where: catalogRecipeWhere(businessId, scope),
    include: RECIPE_LINE_INCLUDE,
  });
}

/**
 * {@link loadCatalogRecipes} without the ingredient units
 * ({@link RECIPE_STOCK_INCLUDE}): for the consumption walk and the
 * availability restate.
 */
export async function loadStockRecipes(
  db: Db,
  businessId: string,
  scope: CatalogRecipeScope | null,
): Promise<StockRecipe[]> {
  if (scope && scopeIsEmpty(scope)) return [];
  if (!scope) {
    return allRecipesPaged((page) =>
      db.recipe.findMany({
        ...page,
        where: { ...catalogRecipeWhere(businessId, null), ...page.where },
        include: RECIPE_STOCK_INCLUDE,
      }),
    );
  }
  return db.recipe.findMany({
    where: catalogRecipeWhere(businessId, scope),
    include: RECIPE_STOCK_INCLUDE,
  });
}

/**
 * Recipes per page when a whole business is loaded (`scope` null). RX-41:
 * Prisma loads an include with one `IN (…)` of the parent ids, and a retail
 * outlet with 20k stock-linked variants has 20k+ recipes, past Postgres'
 * bind-parameter limit (P2029), so "Recompute availability" and a low
 * threshold change failed there. Pages keep each `IN` well under it.
 */
export const RECIPE_PAGE_SIZE = 5000;

/** Every page of a business-wide recipe read, in id order (keyset paging). */
export async function allRecipesPaged<R extends { id: string }>(
  read: (page: {
    where: { id?: { gt: string } };
    orderBy: { id: 'asc' };
    take: number;
  }) => Promise<R[]>,
): Promise<R[]> {
  const out: R[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await read({
      where: after === undefined ? {} : { id: { gt: after } },
      orderBy: { id: 'asc' },
      take: RECIPE_PAGE_SIZE,
    });
    out.push(...rows);
    if (rows.length < RECIPE_PAGE_SIZE) return out;
    after = rows[rows.length - 1].id;
  }
}

/** Index loaded recipes into the lookups the pure walk reads. */
export function recipeBookOf<R extends StockRecipe>(
  recipes: readonly R[],
): RecipeBook & {
  baseRecipe(menuItemId: string): R | undefined;
  optionRecipe(menuItemId: string, optionId: string): R | undefined;
} {
  const base = new Map<string, R>();
  const own = new Map<string, R>();
  const library = new Map<string, R>();
  for (const r of recipes) {
    if (r.ownerType === 'catalog_item' && r.menuItemId && !r.optionId) {
      base.set(r.menuItemId, r);
    } else if (r.ownerType === 'catalog_option' && r.optionId) {
      if (r.menuItemId) own.set(`${r.menuItemId}\u0000${r.optionId}`, r);
      else library.set(r.optionId, r);
    }
  }
  const cache = new Map<string, RecipeInput>();
  const input = (r: R | undefined) => {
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
