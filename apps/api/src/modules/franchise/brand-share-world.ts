import type { Prisma } from '@prisma/client';
import type { HqOutlet, HqScope } from 'src/lib/franchise';
import {
  assembleMenu,
  DEFAULT_LOCKED_FIELDS,
  loadBrandCatalogRows,
  loadWritableCatalogRows,
  menuDataOf,
  type BrandCatalogInfo,
  type ExistingOverride,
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

/** Per outlet: its overrides of the brand catalog's targets (H1). */
async function overridesByOutlet(
  db: Db,
  ids: readonly string[],
  brandCatalogId: string | null,
): Promise<Map<string, Map<string, ExistingOverride>>> {
  const out = new Map<string, Map<string, ExistingOverride>>();
  if (!ids.length || !brandCatalogId) return out;
  const rows = await db.$queryRaw<
    Array<{
      businessId: string;
      kind: string;
      targetId: string;
      price: string | null;
      isAvailable: boolean | null;
      hidden: boolean;
    }>
  >`SELECT business_id AS "businessId", target_kind AS kind, target_id AS "targetId",
           price::text AS price, is_available AS "isAvailable", hidden
      FROM catalog_outlet_overrides
     WHERE business_id = ANY(${[...ids]}::text[]) AND catalog_id = ${brandCatalogId}`;
  for (const r of rows) {
    const m = out.get(r.businessId) ?? new Map<string, ExistingOverride>();
    m.set(`${r.kind}:${r.targetId}`, {
      price: r.price,
      isAvailable: r.isAvailable,
      hidden: r.hidden,
    });
    out.set(r.businessId, m);
  }
  return out;
}

/** Per outlet and item id: open orders with a line of it (H2). */
async function openOrdersByOutlet(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (!ids.length) return out;
  const rows = await db.$queryRaw<
    Array<{ businessId: string; itemId: string; n: number }>
  >`SELECT o.business_id AS "businessId", li->>'menuItemId' AS "itemId",
           count(DISTINCT o.id)::int AS n
      FROM orders o
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li
     WHERE o.business_id = ANY(${[...ids]}::text[]) AND o.deleted_at IS NULL
       AND o.status NOT IN ('completed', 'cancelled', 'refunded')
       AND li->>'menuItemId' IS NOT NULL
     GROUP BY 1, 2`;
  for (const r of rows) {
    const m = out.get(r.businessId) ?? new Map<string, number>();
    m.set(r.itemId, r.n);
    out.set(r.businessId, m);
  }
  return out;
}

/**
 * What a share or match plans from, read through `db` (the apply's
 * transaction, after its locks; a read-only one for a preview): the brand
 * catalog (brand write scope), and every outlet of `scope` (and only those:
 * the caller's HQ scope) with its own catalog through its own write scope,
 * its adopted-item aliases, its overrides of brand targets and its open
 * orders' items, each filtered by its business id. Outlets in another
 * currency are listed but not read (they don't read the brand).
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
  const extras = {
    aliasRows,
    overrides: await overridesByOutlet(db, ids, brand?.id ?? null),
    open: await openOrdersByOutlet(db, ids),
  };
  const read: ShareOutlet[] = [];
  for (const o of outlets) {
    read.push(await outletRead(db, { outlet: o, currency, extras }));
  }
  return {
    brandCatalogId: brand?.id ?? null,
    currency,
    policy: policyOf(brand),
    brand: brandMenu,
    outlets: read,
  };
}

/** The brand's override policy (a brand without a catalog yet: the default). */
function policyOf(brand: BrandCatalogInfo | null): ShareWorld['policy'] {
  if (!brand) {
    return {
      pricePolicy: 'free',
      priceBandPct: null,
      lockedFields: [...DEFAULT_LOCKED_FIELDS],
    };
  }
  return {
    pricePolicy: brand.pricePolicy,
    priceBandPct: brand.priceBandPct,
    lockedFields: brand.lockedFields,
  };
}

/** One outlet as the planner reads it (its own catalog: its write scope). */
async function outletRead(
  db: Db,
  r: {
    outlet: HqOutlet;
    currency: string;
    extras: {
      aliasRows: ReadonlyArray<{ businessId: string; aliasId: string }>;
      overrides: Map<string, Map<string, ExistingOverride>>;
      open: Map<string, Map<string, number>>;
    };
  },
): Promise<ShareOutlet> {
  const b = r.outlet.businessId;
  const skip = skipReasonOf(r.outlet, r.currency);
  const menu =
    skip === 'other_currency'
      ? EMPTY
      : menuDataOf(assembleMenu(await loadWritableCatalogRows(db, b, HEAD)));
  return {
    businessId: b,
    name: r.outlet.name,
    skip,
    menu,
    aliased: new Set(
      r.extras.aliasRows
        .filter((a) => a.businessId === b)
        .map((a) => a.aliasId),
    ),
    overrides: r.extras.overrides.get(b) ?? new Map(),
    openOrders: r.extras.open.get(b) ?? new Map(),
  };
}

/** Per outlet: the item ids and library option ids whose recipes a plan needs. */
function wantedRecipes(links: readonly PlannedLink[]) {
  const want = new Map<string, { items: Set<string>; options: Set<string> }>();
  for (const l of links) {
    const w = want.get(l.businessId) ?? {
      items: new Set(),
      options: new Set(),
    };
    w.items.add(l.local.id).add(l.target.id);
    const ids = l.localGroups.flatMap((g) => g.options.map((o) => o.id));
    for (const id of ids) {
      w.options.add(id);
      if (l.optionMap[id]) w.options.add(l.optionMap[id]);
    }
    want.set(l.businessId, w);
  }
  return want;
}

/**
 * The recipes a link plan needs, per outlet: the linked local and target
 * items' own, and (H3) those of the local item's library options and of the
 * brand options they map to. One statement per outlet, filtered by its
 * business id.
 */
export async function loadLinkRecipes(
  db: Db,
  links: readonly PlannedLink[],
): Promise<Map<string, RecipeRef[]>> {
  const want = wantedRecipes(links);
  const out = new Map<string, RecipeRef[]>();
  for (const [businessId, w] of want) {
    out.set(
      businessId,
      await db.recipe.findMany({
        where: {
          businessId,
          OR: [
            { menuItemId: { in: [...w.items] } },
            { menuItemId: null, optionId: { in: [...w.options] } },
          ],
        },
        select: { id: true, ownerType: true, menuItemId: true, optionId: true },
        orderBy: { id: 'asc' },
      }),
    );
  }
  return out;
}
