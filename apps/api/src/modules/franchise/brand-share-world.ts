import type { Prisma } from '@prisma/client';
import type { HqOutlet, HqScope } from 'src/lib/franchise';
import {
  assembleMenu,
  DEFAULT_LOCKED_FIELDS,
  loadBrandCatalogRows,
  loadWritableCatalogRows,
  menuDataOf,
  type BrandCatalogInfo,
  type RecipeRef,
} from 'src/modules/catalog';
import type { MenuData } from 'src/modules/menu';
import type {
  PlannedLink,
  ShareOutlet,
  ShareSkipReason,
  ShareWorld,
} from './brand-share-plan';

type Db = Prisma.TransactionClient;

/** A catalog read for planning only (no head of its own to report). */
const HEAD = { revision: 0, menuVersion: 1 } as const;

const EMPTY: MenuData = { categories: [], items: [], modifierGroups: [] };

/**
 * ML-5: why an outlet of the HQ scope takes no part in a share or match.
 * HQ writes an outlet's own catalog only where it is that outlet's owner
 * (company outlets) or a franchisee gave it manager access (as adopt and
 * publish do); only active outlets in the brand's currency read the brand.
 */
export function skipReasonOf(
  o: Pick<HqOutlet, 'currency' | 'status' | 'relation' | 'hqAccess'>,
  currency: string,
): ShareSkipReason | null {
  if (o.currency !== currency) return 'other_currency';
  if (o.status !== 'active') return 'inactive';
  if (o.relation === 'franchisee' && o.hqAccess !== 'manager') {
    return 'console_access';
  }
  return null;
}

/**
 * What a share or match plans from, read through `db` (the apply's
 * transaction, after its locks; a read-only one for a preview): the brand
 * catalog (brand write scope), and every outlet of `scope` (and only those:
 * the caller's HQ scope) with its own catalog through its own write scope
 * and its adopted-item aliases, filtered by its business id. Outlets in
 * another currency are listed but not read (they don't read the brand).
 */
export async function loadShareWorld(
  db: Db,
  scope: HqScope,
  brand: BrandCatalogInfo | null,
  currency: string,
): Promise<ShareWorld> {
  const brandMenu = brand
    ? menuDataOf(
        assembleMenu(await loadBrandCatalogRows(db, scope.franchiseId, HEAD)),
      )
    : EMPTY;
  const outlets = [...scope.outlets].sort((a, b) =>
    a.businessId < b.businessId ? -1 : 1,
  );
  const ids = outlets.map((o) => o.businessId);
  const aliasRows = ids.length
    ? await db.$queryRaw<Array<{ businessId: string; aliasId: string }>>`
        SELECT business_id AS "businessId", alias_id AS "aliasId"
          FROM catalog_item_aliases WHERE business_id = ANY(${ids}::text[])`
    : [];
  const read: ShareOutlet[] = [];
  for (const o of outlets) {
    const skip = skipReasonOf(o, currency);
    const menu =
      skip === 'other_currency'
        ? EMPTY
        : menuDataOf(
            assembleMenu(await loadWritableCatalogRows(db, o.businessId, HEAD)),
          );
    read.push({
      businessId: o.businessId,
      name: o.name,
      skip,
      menu,
      aliased: new Set(
        aliasRows
          .filter((a) => a.businessId === o.businessId)
          .map((a) => a.aliasId),
      ),
    });
  }
  return {
    brandCatalogId: brand?.id ?? null,
    currency,
    policy: brand
      ? {
          pricePolicy: brand.pricePolicy,
          priceBandPct: brand.priceBandPct,
          lockedFields: brand.lockedFields,
        }
      : {
          pricePolicy: 'free',
          priceBandPct: null,
          lockedFields: [...DEFAULT_LOCKED_FIELDS],
        },
    brand: brandMenu,
    outlets: read,
  };
}

/**
 * The recipes of every linked local and target item, per outlet: one
 * statement per outlet, each filtered by that outlet's business id.
 */
export async function loadLinkRecipes(
  db: Db,
  links: readonly PlannedLink[],
): Promise<Map<string, RecipeRef[]>> {
  const ids = new Map<string, Set<string>>();
  for (const l of links) {
    const set = ids.get(l.businessId) ?? new Set<string>();
    set.add(l.local.id).add(l.target.id);
    ids.set(l.businessId, set);
  }
  const out = new Map<string, RecipeRef[]>();
  for (const [businessId, items] of ids) {
    out.set(
      businessId,
      await db.recipe.findMany({
        where: { businessId, menuItemId: { in: [...items] } },
        select: { id: true, ownerType: true, menuItemId: true, optionId: true },
        orderBy: { id: 'asc' },
      }),
    );
  }
  return out;
}
