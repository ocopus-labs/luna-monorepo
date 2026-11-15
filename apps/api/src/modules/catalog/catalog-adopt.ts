import { randomUUID } from 'crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { withCatalogScope, withCatalogWriteScope } from './catalog-scope';
import { CatalogRepository } from './catalog.repository';

/**
 * CAT-8b: "adopt into brand" (foundations plan §3.3, §3.8 "CAT-8").
 *
 * Franchise HQ maps one of an outlet's **own** items X onto a **brand** item
 * Y that is on the outlet's menu. In ONE transaction (the caller's; the
 * franchise module adds the stock-state recompute, which lives in inventory):
 *
 * 1. the brand `catalogs` row is locked (caller), then the outlet's head
 *    (§3.5 lock order), and the plan below is re-checked under those locks;
 * 2. X is archived in the outlet's own catalog by the CAT-3 writer (deleted =
 *    archived: history, combos and old price books keep resolving it) and
 *    taken out of its quick groups; the writer bumps the outlet's revision,
 *    writes the change-feed row and the price book of the new revision;
 * 3. the outlet's recipes of X move to Y: the base recipe as is, each option
 *    recipe to the matching option of Y (explicit `optionMap`, else the same
 *    option id, else the one option of the same list with the same name);
 *    an option recipe with no match refuses the whole adopt (a report says
 *    which), so no recipe is ever lost or guessed;
 * 4. the outlet's staff favorites of X move to Y (one per person);
 * 5. `catalog_item_aliases (business, X) → (brand catalog, Y)` is written.
 *
 * History is never rewritten: orders, `sales_daily_items`, reviews and
 * appointments keep X; reports group X under Y through the alias
 * (`catalogItemAliasesSql`). Refused (409 `CATALOG_ADOPT_REFUSED`, nothing
 * written, `details.blockers`) when the outlet's currency isn't the brand's,
 * Y isn't on the outlet's menu (another brand, archived, hidden there, or
 * shadowed by an own item), X isn't a live own item, X is a component of a
 * live combo, or a recipe can't move. `plan` (the dry run) reports exactly
 * what `apply` would do and writes nothing.
 *
 * Tenant isolation: the business must be a member of the franchise the HQ
 * route checked (else 404); X is read through the outlet's write scope (its
 * own catalog only), Y through its read scope; recipes, favorites and the
 * alias are filtered by the business id.
 */

export interface AdoptInput {
  businessId: string;
  /** From an HQ route already checked with `validateFranchiseAccess`. */
  franchiseId: string;
  localItemId: string;
  brandItemId: string;
  /** X's option id → Y's option id, for option recipes (optional). */
  optionMap?: Record<string, string>;
  userId?: string | null;
}

export type AdoptBlockerCode =
  | 'no_brand_catalog'
  | 'currency_mismatch'
  | 'local_item_not_found'
  | 'local_item_in_combo'
  | 'brand_item_out_of_scope'
  | 'brand_item_archived'
  | 'brand_item_hidden'
  | 'already_adopted'
  | 'recipe_conflict'
  | 'option_recipe_unmapped'
  | 'option_map_invalid';

export interface AdoptBlocker {
  code: AdoptBlockerCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface AdoptRecipeMove {
  recipeId: string;
  ownerType: string;
  /** null for the base recipe. */
  fromOptionId: string | null;
  toOptionId: string | null;
  /** The options' names (null for the base recipe), so a preview reads. */
  fromOptionName: string | null;
  toOptionName: string | null;
}

/**
 * What a guest pays for the item before and after: the outlet's own X, and
 * Y as the outlet sells it (its override price, if any). Decimal strings.
 */
export interface AdoptItemPricing {
  price: string;
  taxCode: string | null;
  taxCategory: string | null;
  customTaxRate: string | null;
}

export interface AdoptPlan {
  businessId: string;
  /**
   * ML-5: X's option / variant id → Y's, for every option that has a
   * counterpart (stored on the alias, so open and offline orders citing X
   * still price and deduct).
   */
  optionMap: Record<string, string>;
  franchiseId: string;
  localItem: ({ id: string; name: string } & AdoptItemPricing) | null;
  brandItem:
    ({ id: string; name: string; catalogId: string } & AdoptItemPricing) | null;
  blockers: AdoptBlocker[];
  /** The outlet's recipes of X that move to Y. */
  recipes: AdoptRecipeMove[];
  /** Staff favorites of X: moved to Y, or dropped where the person has Y. */
  favorites: { moved: number; merged: number };
  /** Quick groups X leaves. */
  groups: string[];
  /** Menu items whose stock state is recomputed (X's rows go). */
  stockStateItemIds: string[];
  /** The outlet's catalog revision now and after the adopt. */
  revision: { current: number; next: number };
  /**
   * Open orders (not completed, cancelled or refunded) with a line of X:
   * stock for those lines is taken by X's recipe when they reach the
   * kitchen, and X has none after the adopt, so they deduct nothing.
   */
  openOrdersWithItem: number;
}

export interface AdoptResult {
  plan: AdoptPlan;
  revision: number;
}

type Tx = Prisma.TransactionClient;
/**
 * An option list slot, or ML-5 `variant`: a variant is matched like an
 * option, by id or by its axis values (`name` = `size=m|colour=navy`).
 */
export type OptionSlot = 'sizes' | 'spiceLevels' | 'addOns' | 'variant';
export interface OptionRow {
  slot: OptionSlot;
  id: string;
  name: string;
}

/**
 * ML-5: a variant's axis values as one comparable name (axis keys in order,
 * values lower case): two variants with the same values are the same SKU
 * slot, whatever their ids. `vv`/`v` aliases as in the option reads.
 */
const VARIANT_KEY_SQL = Prisma.sql`COALESCE((SELECT string_agg(vv.axis_key || '=' || lower(btrim(vv.value)), '|' ORDER BY vv.axis_key)
             FROM catalog_variant_values vv
            WHERE vv.catalog_id = v.catalog_id AND vv.variant_id = v.id), '')`;

/** The same key from a wire variant's values (as `VARIANT_KEY_SQL`). */
export function variantKey(values: Record<string, string>): string {
  return Object.keys(values)
    .sort()
    .map((k) => `${k}=${(values[k] ?? '').trim().toLowerCase()}`)
    .join('|');
}

export interface RecipeRef {
  id: string;
  ownerType: string;
  menuItemId: string | null;
  optionId: string | null;
}

export interface RecipeMovePlan {
  moves: AdoptRecipeMove[];
  unmapped: Array<{ optionId: string; name: string | null }>;
  conflicts: Array<{ recipeId: string; optionId: string | null }>;
  invalidMap: string[];
}

/**
 * Where each recipe of X goes on Y (pure; adopt and ML-5 share/match): the
 * base recipe as is, an option or variant recipe to its `mapOption` match.
 * `recipes` are the outlet's recipes of X and Y; one Y already has for the
 * same slot is a conflict, an option with no match is unmapped.
 */
export function planRecipeMoves(p: {
  recipes: readonly RecipeRef[];
  localItemId: string;
  brandItemId: string;
  xOptions: readonly OptionRow[];
  yOptions: readonly OptionRow[];
  optionMap?: Record<string, string>;
}): RecipeMovePlan {
  const ofY = p.recipes.filter((r) => r.menuItemId === p.brandItemId);
  const ofX = p.recipes.filter((r) => r.menuItemId === p.localItemId);
  const out: RecipeMovePlan = {
    moves: [],
    unmapped: [],
    conflicts: [],
    invalidMap: [],
  };
  const taken = new Set(ofY.map((r) => `${r.ownerType}|${r.optionId ?? ''}`));
  const nameOf = (rows: readonly OptionRow[], id: string | null) =>
    id === null ? null : (rows.find((o) => o.id === id)?.name ?? null);
  for (const r of ofX) {
    let to: string | null = null;
    if (r.optionId !== null) {
      const from = p.xOptions.find((o) => o.id === r.optionId);
      to = mapOption(r.optionId, from, p.yOptions, p.optionMap, out.invalidMap);
      if (to === null) {
        out.unmapped.push({ optionId: r.optionId, name: from?.name ?? null });
        continue;
      }
    }
    const key = `${r.ownerType}|${to ?? ''}`;
    if (taken.has(key)) {
      out.conflicts.push({ recipeId: r.id, optionId: to });
      continue;
    }
    taken.add(key);
    out.moves.push({
      recipeId: r.id,
      ownerType: r.ownerType,
      fromOptionId: r.optionId,
      toOptionId: to,
      fromOptionName: nameOf(p.xOptions, r.optionId),
      toOptionName: nameOf(p.yOptions, to),
    });
  }
  return out;
}

/** The blockers a recipe plan raises (adopt's wording). */
export function recipeBlockers(plan: RecipeMovePlan): AdoptBlocker[] {
  const out: AdoptBlocker[] = [];
  if (plan.invalidMap.length) {
    out.push({
      code: 'option_map_invalid',
      message: "Some options in the mapping aren't options of the brand item.",
      details: { optionIds: [...new Set(plan.invalidMap)] },
    });
  }
  if (plan.unmapped.length) {
    out.push({
      code: 'option_recipe_unmapped',
      message:
        'Some option recipes have no matching option on the brand item. Map them (optionMap) or remove those recipes first.',
      details: { options: plan.unmapped },
    });
  }
  if (plan.conflicts.length) {
    out.push({
      code: 'recipe_conflict',
      message:
        'The brand item already has a recipe at this outlet for the same thing. Remove one of them first.',
      details: { recipes: plan.conflicts },
    });
  }
  return out;
}

/** As `menu-option-ids` compares names: trimmed, inner spaces collapsed, lower case. */
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

@Injectable()
export class CatalogAdoptRepository {
  constructor(private readonly catalog: CatalogRepository) {}

  /**
   * What adopting X into Y would do at the outlet, and what refuses it.
   * Reads only. `apply` calls it again under its locks.
   */
  async plan(db: Tx, input: AdoptInput): Promise<AdoptPlan> {
    const { businessId: b, franchiseId: f } = input;
    const X = input.localItemId;
    const Y = input.brandItemId;
    const [biz] = await db.$queryRaw<
      Array<{
        currency: string;
        franchiseId: string | null;
        relation: string | null;
        hqAccess: string | null;
      }>
    >`SELECT currency, franchise_id AS "franchiseId",
             franchise_relation AS relation, hq_access AS "hqAccess"
        FROM businesses WHERE id = ${b} AND status <> 'deleted'`;
    if (!biz || biz.franchiseId !== f) {
      throw new NotFoundException('Business not found in this franchise');
    }
    // Re-checked here, under the brand and head locks in `apply`: a
    // franchisee that withdrew manager access meanwhile is refused.
    if (biz.relation === 'franchisee' && biz.hqAccess !== 'manager') {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message:
          'This outlet is run by a franchisee and has not given your brand manager access.',
      });
    }
    const blockers: AdoptBlocker[] = [];
    const block = (
      code: AdoptBlockerCode,
      message: string,
      details?: Record<string, unknown>,
    ) => blockers.push({ code, message, ...(details && { details }) });

    const [brand] = await db.$queryRaw<
      Array<{ id: string; currency: string }>
    >`SELECT id, currency FROM catalogs WHERE franchise_id = ${f}`;
    if (!brand) {
      block('no_brand_catalog', 'This brand has no menu yet.');
    } else if (brand.currency !== biz.currency) {
      block(
        'currency_mismatch',
        "This outlet sells in another currency than the brand menu, so it can't use brand items.",
        { outletCurrency: biz.currency, brandCurrency: brand.currency },
      );
    }

    // CAT-7a: the rows are the only truth, so there is no "stale rows"
    // blocker any more; an outlet without its own items is refused below
    // (`local_item_not_found`).
    const [head] = await db.$queryRaw<Array<{ revision: number | null }>>`
      SELECT h.revision FROM menu_items h WHERE h.business_id = ${b}`;
    const current = Number(head?.revision ?? 0);

    // X: a live item of the outlet's OWN catalog (write scope).
    const [local] = await db.$queryRaw<
      Array<{ id: string; name: string; archived: boolean } & AdoptItemPricing>
    >(
      withCatalogWriteScope(
        b,
        Prisma.sql`SELECT t.id, t.name, t.price::text AS price, t.tax_code AS "taxCode",
                 t.tax_category AS "taxCategory", t.custom_tax_rate::text AS "customTaxRate",
                 t.archived_at IS NOT NULL AS archived
          FROM catalog_items t JOIN catalog_write_scope s ON s.id = t.catalog_id
         WHERE t.id = ${X}`,
      ),
    );
    if (!local || local.archived) {
      block(
        'local_item_not_found',
        "That item isn't one of this outlet's own items on its menu.",
        { localItemId: X },
      );
    }
    const xOptions = local ? await this.ownOptions(db, b, X) : [];
    const combos = local
      ? await db.$queryRaw<Array<{ id: string }>>(
          withCatalogWriteScope(
            b,
            Prisma.sql`SELECT DISTINCT c.combo_item_id AS id
              FROM catalog_combo_components c
              JOIN catalog_write_scope s ON s.id = c.catalog_id
              JOIN catalog_items k ON k.catalog_id = c.catalog_id AND k.id = c.combo_item_id
             WHERE c.component_item_id = ${X} AND k.archived_at IS NULL
             ORDER BY 1`,
          ),
        )
      : [];
    if (combos.length) {
      block(
        'local_item_in_combo',
        'That item is part of a combo at this outlet. Take it out of the combo first.',
        { comboItemIds: combos.map((c) => c.id) },
      );
    }
    const groups = local
      ? (
          await db.$queryRaw<Array<{ id: string }>>(
            withCatalogWriteScope(
              b,
              Prisma.sql`SELECT g.group_id AS id FROM catalog_group_items g
                JOIN catalog_write_scope s ON s.id = g.catalog_id
               WHERE g.item_id = ${X} ORDER BY 1`,
            ),
          )
        ).map((g) => g.id)
      : [];

    // Y: a live brand item on the outlet's menu (read scope: same currency,
    // still a member), not hidden there and not shadowed by an own item.
    let brandItem: AdoptPlan['brandItem'] = null;
    let yOptions: OptionRow[] = [];
    if (brand) {
      const [row] = await db.$queryRaw<
        Array<
          {
            id: string;
            name: string;
            catalogId: string;
            archived: boolean;
            hidden: boolean;
            shadowed: boolean;
          } & AdoptItemPricing
        >
      >(
        withCatalogScope(
          b,
          Prisma.sql`SELECT t.id, t.name, t.catalog_id AS "catalogId",
                 COALESCE(o.price, t.price)::text AS price, t.tax_code AS "taxCode",
                 t.tax_category AS "taxCategory", t.custom_tax_rate::text AS "customTaxRate",
                 t.archived_at IS NOT NULL AS archived,
                 COALESCE(o.hidden, false) AS hidden,
                 EXISTS (SELECT 1 FROM catalog_items l
                           JOIN catalogs lc ON lc.id = l.catalog_id AND lc.business_id = ${b}
                          WHERE l.id = t.id) AS shadowed
            FROM catalog_items t
            JOIN catalog_scope s ON s.id = t.catalog_id
            LEFT JOIN catalog_outlet_overrides o
              ON o.business_id = ${b} AND o.catalog_id = t.catalog_id
             AND o.target_kind = 'item' AND o.target_id = t.id
           WHERE t.catalog_id = ${brand.id} AND t.id = ${Y}`,
        ),
      );
      if (!row || row.shadowed) {
        if (brand.currency === biz.currency) {
          block(
            'brand_item_out_of_scope',
            "That brand item isn't on this outlet's menu.",
            { brandItemId: Y },
          );
        }
      } else if (row.archived) {
        block('brand_item_archived', 'That brand item was removed.', {
          brandItemId: Y,
        });
      } else if (row.hidden) {
        block(
          'brand_item_hidden',
          'This outlet hides that brand item. Show it there first.',
          { brandItemId: Y },
        );
      }
      if (row && !row.shadowed) {
        brandItem = {
          id: row.id,
          name: row.name,
          catalogId: row.catalogId,
          ...pricingOf(row),
        };
        yOptions = await this.brandOptions(db, b, row.catalogId, Y);
      }
    }

    const [alias] = await db.$queryRaw<Array<{ itemId: string }>>`
      SELECT item_id AS "itemId" FROM catalog_item_aliases
       WHERE business_id = ${b} AND alias_id = ${X}`;
    if (alias) {
      block(
        'already_adopted',
        'That item was already adopted into the brand menu.',
        {
          brandItemId: alias.itemId,
        },
      );
    }

    // Recipes (tenant rows of the outlet).
    const recipes = await db.recipe.findMany({
      where: { businessId: b, menuItemId: { in: [X, Y] } },
      select: { id: true, ownerType: true, menuItemId: true, optionId: true },
      orderBy: { id: 'asc' },
    });
    // Without a brand item there is nothing to map onto (its own blocker
    // says why); the recipe report would only repeat it.
    const planned = planRecipeMoves({
      recipes: brandItem ? recipes : recipes.filter((r) => r.menuItemId !== X),
      localItemId: X,
      brandItemId: Y,
      xOptions,
      yOptions,
      optionMap: input.optionMap,
    });
    const moves = planned.moves;
    for (const bl of recipeBlockers(planned)) blockers.push(bl);

    const [fav] = await db.$queryRaw<Array<{ moved: number; merged: number }>>`
      SELECT count(*) FILTER (WHERE NOT dup)::int AS moved,
             count(*) FILTER (WHERE dup)::int AS merged
        FROM (SELECT EXISTS (SELECT 1 FROM staff_favorites g
                              WHERE g.business_id = f.business_id
                                AND g.user_id = f.user_id
                                AND g.menu_item_id = ${Y}) AS dup
                FROM staff_favorites f
               WHERE f.business_id = ${b} AND f.menu_item_id = ${X}) x`;

    const [open] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM orders o
       WHERE o.business_id = ${b} AND o.deleted_at IS NULL
         AND o.status NOT IN ('completed', 'cancelled', 'refunded')
         AND jsonb_typeof(o.items) = 'array'
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(o.items) li
                      WHERE li->>'menuItemId' = ${X})`;

    return {
      businessId: b,
      franchiseId: f,
      localItem: local
        ? { id: local.id, name: local.name, ...pricingOf(local) }
        : null,
      brandItem,
      blockers,
      recipes: moves,
      optionMap: fullOptionMap(xOptions, yOptions, input.optionMap),
      favorites: { moved: fav?.moved ?? 0, merged: fav?.merged ?? 0 },
      groups,
      stockStateItemIds: [X, Y],
      revision: { current, next: current + 1 },
      openOrdersWithItem: open?.n ?? 0,
    };
  }

  /**
   * Adopt, inside the caller's transaction (which locked the brand catalog
   * row first, §3.5): head lock, plan re-checked, then the writes. Throws
   * 409 `CATALOG_ADOPT_REFUSED` (nothing written) on any blocker. The caller
   * recomputes X's and Y's stock states in the same transaction and emits
   * `catalog:changed` after commit.
   */
  async apply(tx: Tx, input: AdoptInput): Promise<AdoptResult> {
    const { businessId: b } = input;
    const X = input.localItemId;
    await this.catalog.lockHeadInTx(tx, b);
    const plan = await this.plan(tx, input);
    if (plan.blockers.length || !plan.brandItem) {
      throw new ConflictException({
        code: 'CATALOG_ADOPT_REFUSED',
        message:
          plan.blockers[0]?.message ??
          "This item can't be adopted into the brand menu.",
        details: { blockers: plan.blockers },
      });
    }
    const Y = plan.brandItem.id;

    // 2. Archive X (and take it out of its quick groups); bumps the revision.
    const write = await this.catalog.writeInExistingTx(tx, b, (draft) => {
      if (!draft.items.some((i) => i.id === X)) {
        throw new NotFoundException(`Menu item with ID ${X} not found`);
      }
      draft.items = draft.items.filter((i) => i.id !== X);
      const now = new Date().toISOString();
      draft.groups = draft.groups?.map((g) =>
        g.itemIds?.includes(X)
          ? {
              ...g,
              itemIds: g.itemIds.filter((id) => id !== X),
              updatedAt: now,
            }
          : g,
      );
    });

    // 3–5. Recipes, favorites and the alias.
    await this.moveLinkInTx(tx, {
      businessId: b,
      localItemId: X,
      brandItemId: Y,
      brandCatalogId: plan.brandItem.catalogId,
      recipes: plan.recipes,
      optionMap: plan.optionMap,
      userId: input.userId ?? null,
    });
    return { plan, revision: write.revision };
  }

  /**
   * CAT-8b / ML-5: what linking an archived local item X to brand item Y
   * moves, inside the caller's transaction (head locked, X already archived
   * by the CAT-3 writer, Y live in the outlet's read scope): X's recipes to
   * Y (each to its planned option or variant), X's staff favorites to Y (one
   * per person), and the alias `(business, X) → (brand catalog, Y)`. A
   * recipe of X that changed meanwhile, or one left behind, refuses the
   * whole transaction (409 `CATALOG_ADOPT_REFUSED`), never an orphan.
   * Every statement is filtered by the business id.
   */
  async moveLinkInTx(
    tx: Tx,
    link: {
      businessId: string;
      localItemId: string;
      brandItemId: string;
      brandCatalogId: string;
      recipes: readonly AdoptRecipeMove[];
      /** X's option / variant ids → Y's (stored on the alias). */
      optionMap: Readonly<Record<string, string>>;
      userId: string | null;
    },
  ): Promise<void> {
    const { businessId: b, localItemId: X, brandItemId: Y } = link;
    const changed = () =>
      new ConflictException({
        code: 'CATALOG_ADOPT_REFUSED',
        message: "This item's recipes changed meanwhile. Try again.",
        details: { blockers: [] },
      });
    // Recipes: X → Y (conflicts were refused by the plan; the unique owner
    // key would roll everything back anyway).
    for (const m of link.recipes) {
      const n = await tx.recipe.updateMany({
        where: { businessId: b, id: m.recipeId, menuItemId: X },
        data: {
          menuItemId: Y,
          optionId: m.toOptionId,
          version: { increment: 1 },
          updatedBy: link.userId,
        },
      });
      if (n.count !== 1) throw changed();
    }
    // Nothing of X's left behind: a recipe saved for X after the plan read
    // (a save racing the link) refuses it rather than being orphaned on the
    // archived item.
    const left = await tx.recipe.count({
      where: { businessId: b, menuItemId: X },
    });
    if (left !== 0) throw changed();

    // Favorites: one per person, on Y.
    await tx.$executeRaw`
      DELETE FROM staff_favorites f
       WHERE f.business_id = ${b} AND f.menu_item_id = ${X}
         AND EXISTS (SELECT 1 FROM staff_favorites g
                      WHERE g.business_id = f.business_id AND g.user_id = f.user_id
                        AND g.menu_item_id = ${Y})`;
    await tx.$executeRaw`
      UPDATE staff_favorites SET menu_item_id = ${Y}
       WHERE business_id = ${b} AND menu_item_id = ${X}`;

    // The alias, only to a brand item in the outlet's read scope.
    const n = await tx.$executeRaw(
      withCatalogScope(
        b,
        Prisma.sql`INSERT INTO catalog_item_aliases
            (business_id, alias_id, catalog_id, item_id, option_map, created_at, created_by)
          SELECT ${b}, ${X}, t.catalog_id, t.id, ${JSON.stringify(link.optionMap)}::jsonb,
                 (now() AT TIME ZONE 'UTC'), ${link.userId}
            FROM catalog_items t JOIN catalog_scope s ON s.id = t.catalog_id
           WHERE t.catalog_id = ${link.brandCatalogId} AND t.id = ${Y}`,
      ),
    );
    if (n !== 1) {
      throw new Error('adopt: the brand item left the outlet scope under lock');
    }
  }

  /**
   * ML-5 (review H3): copy the outlet's library option recipes (`menu_item_id`
   * NULL, keyed by option id) onto the brand options its item now uses, with
   * their lines, inside the caller's transaction. The outlet's own group
   * keeps its recipes (other own items may use it). Filtered by business id.
   */
  async copyOptionRecipesInTx(
    tx: Tx,
    businessId: string,
    copies: ReadonlyArray<{ recipeId: string; toOptionId: string }>,
    userId: string | null,
  ): Promise<number> {
    let made = 0;
    for (const c of copies) {
      const r = await tx.recipe.findFirst({
        where: { businessId, id: c.recipeId, menuItemId: null },
        include: { lines: true },
      });
      if (!r) {
        throw new ConflictException({
          code: 'CATALOG_SHARE_REFUSED',
          message:
            "An add-on's stock recipe changed meanwhile. Check again and retry.",
          details: { blockers: [] },
        });
      }
      const id = randomUUID();
      await tx.recipe.create({
        data: {
          id,
          businessId,
          ownerType: r.ownerType,
          menuItemId: null,
          optionId: c.toOptionId,
          inventoryItemId: r.inventoryItemId,
          mode: r.mode,
          scaleFactor: r.scaleFactor,
          yieldBase: r.yieldBase,
          needsReview: r.needsReview,
          stopWhenOut: r.stopWhenOut,
          updatedBy: userId,
        },
      });
      if (r.lines.length) {
        await tx.recipeLine.createMany({
          data: r.lines.map((l) => ({
            businessId,
            recipeId: id,
            inventoryItemId: l.inventoryItemId,
            qty: l.qty,
            unit: l.unit,
            qtyBase: l.qtyBase,
            yieldPctOverride: l.yieldPctOverride,
            sortOrder: l.sortOrder,
          })),
        });
      }
      made++;
    }
    return made;
  }

  /** X's own option lists (inline options), through the write scope. */
  private ownOptions(db: Tx, b: string, itemId: string) {
    return db.$queryRaw<OptionRow[]>(
      withCatalogWriteScope(
        b,
        Prisma.sql`SELECT g.legacy_slot AS slot, o.id, o.name, o.sort_order AS sort
          FROM catalog_option_groups g
          JOIN catalog_write_scope s ON s.id = g.catalog_id
          JOIN catalog_options o ON o.catalog_id = g.catalog_id AND o.group_id = g.id
         WHERE g.owner_item_id = ${itemId}
        UNION ALL
        SELECT 'variant' AS slot, v.id, ${VARIANT_KEY_SQL} AS name, v.sort_order AS sort
          FROM catalog_variants v
          JOIN catalog_write_scope s ON s.id = v.catalog_id
         WHERE v.item_id = ${itemId}
         ORDER BY sort, id`,
      ),
    );
  }

  /** Y's own option lists, through the read scope. */
  private brandOptions(db: Tx, b: string, catalogId: string, itemId: string) {
    return db.$queryRaw<OptionRow[]>(
      withCatalogScope(
        b,
        Prisma.sql`SELECT g.legacy_slot AS slot, o.id, o.name, o.sort_order AS sort
          FROM catalog_option_groups g
          JOIN catalog_scope s ON s.id = g.catalog_id
          JOIN catalog_options o ON o.catalog_id = g.catalog_id AND o.group_id = g.id
         WHERE g.catalog_id = ${catalogId} AND g.owner_item_id = ${itemId}
        UNION ALL
        SELECT 'variant' AS slot, v.id, ${VARIANT_KEY_SQL} AS name, v.sort_order AS sort
          FROM catalog_variants v
          JOIN catalog_scope s ON s.id = v.catalog_id
         WHERE v.catalog_id = ${catalogId} AND v.item_id = ${itemId}
         ORDER BY sort, id`,
      ),
    );
  }
}

/** Every option / variant of X that has a counterpart on Y (`mapOption`). */
export function fullOptionMap(
  xOptions: readonly OptionRow[],
  yOptions: readonly OptionRow[],
  explicit?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of xOptions) {
    const to = mapOption(o.id, o, yOptions, explicit, []);
    if (to !== null) out[o.id] = to;
  }
  return out;
}

/** An archived local item's brand item and its option map. */
export interface ItemAlias {
  itemId: string;
  optionMap: Record<string, string>;
}

/**
 * ML-5: the aliases of `ids` at the business (an adopted or shared item's
 * old id → its brand item and option map), for order paths that still cite
 * the old id (open orders, offline sales, returns). One statement on the
 * alias key; empty when none of them was ever adopted.
 */
export async function loadItemAliases(
  db: { $queryRaw: Tx['$queryRaw'] },
  businessId: string,
  ids: readonly string[],
): Promise<Map<string, ItemAlias>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await db.$queryRaw<
    Array<{ aliasId: string; itemId: string; optionMap: unknown }>
  >`SELECT alias_id AS "aliasId", item_id AS "itemId", option_map AS "optionMap"
      FROM catalog_item_aliases
     WHERE business_id = ${businessId} AND alias_id = ANY(${unique}::text[])`;
  return new Map(
    rows.map((r) => [
      r.aliasId,
      {
        itemId: r.itemId,
        optionMap: (r.optionMap ?? {}) as Record<string, string>,
      },
    ]),
  );
}

function pricingOf(r: AdoptItemPricing): AdoptItemPricing {
  return {
    price: r.price,
    taxCode: r.taxCode ?? null,
    taxCategory: r.taxCategory ?? null,
    customTaxRate: r.customTaxRate ?? null,
  };
}

/**
 * The option of Y an option recipe of X moves to: the explicit mapping
 * (which must name an option of Y), else Y's option with the same id, else
 * the one option of the same list (sizes / spice levels / add-ons) with the
 * same name. null = no match (the adopt is refused, never guessed).
 */
export function mapOption(
  optionId: string,
  from: OptionRow | undefined,
  y: readonly OptionRow[],
  explicit: Record<string, string> | undefined,
  invalid: string[],
): string | null {
  const wanted = explicit?.[optionId];
  if (wanted !== undefined) {
    if (y.some((o) => o.id === wanted)) return wanted;
    invalid.push(wanted);
    return null;
  }
  // Ids are unique only per catalog: the same id on Y counts only when it is
  // the same option (same list, same name); else fall through to the name.
  const sameId = y.find((o) => o.id === optionId);
  if (
    sameId &&
    from &&
    sameId.slot === from.slot &&
    norm(sameId.name) === norm(from.name)
  ) {
    return optionId;
  }
  if (!from) return null;
  const same = y.filter(
    (o) => o.slot === from.slot && norm(o.name) === norm(from.name),
  );
  return same.length === 1 ? same[0].id : null;
}

/**
 * The business's adopted-item aliases as `(alias_id, item_id, category_id)`
 * rows, a complete scoped statement usable as a CTE body (CAT-8b): `item_id`
 * is the brand item an old local id was adopted into, `category_id` that
 * item's current category while it is in the business's read scope (NULL
 * otherwise, e.g. after leaving the franchise: the line keeps its stamped
 * category). Report line queries join it on the line's `menu_item_id`, so an
 * adopted item's history is grouped under the brand item with the same
 * totals. Empty (and free) for every business that never adopted.
 */
export function catalogItemAliasesSql(businessId: string): Prisma.Sql {
  return withCatalogScope(
    businessId,
    Prisma.sql`SELECT a.alias_id, a.item_id, t.category_id
        FROM catalog_item_aliases a
        LEFT JOIN (catalog_items t JOIN catalog_scope s ON s.id = t.catalog_id)
          ON t.catalog_id = a.catalog_id AND t.id = a.item_id
       WHERE a.business_id = ${businessId}`,
  );
}
