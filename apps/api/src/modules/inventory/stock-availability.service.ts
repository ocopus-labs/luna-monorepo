import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  MAX_RECIPE_DEPTH,
  type AvailabilityChannel,
  type CatalogStockState,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  dec,
  portionsFor,
  stockStateFor,
  stockStateKey,
  verdictFor,
  type GatingLine,
  type PortionResult,
} from 'src/lib/inventory';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import {
  catalogRecipeWhere,
  effectiveYield,
  inCatalogRecipeScope,
  loadStockRecipes,
  type CatalogRecipeScope,
  type StockRecipe,
} from './recipe-book';
import { loadInventoryFlags, type InventoryFlags } from './inventory-flags';

type Db = Pick<
  Prisma.TransactionClient,
  'recipe' | 'inventoryItem' | 'catalogStockState' | 'business' | '$executeRaw'
>;

/**
 * Catalog recipes a caller already loaded in the same transaction and the
 * scope it loaded them for (`loadStockRecipes(…, { menuItemIds,
 * optionIds })`); see {@link StockAvailabilityService.recompute}.
 */
export interface KnownRecipes {
  recipes: readonly StockRecipe[];
  menuItemIds: readonly string[];
  optionIds: readonly string[];
}

export interface StockStateEntry {
  state: CatalogStockState;
  portions: number | null;
  limitingItemId: string | null;
}

/** A line a selling channel is about to commit. */
export interface SellableLine {
  lineIndex: number;
  menuItemId: string;
  name: string;
  optionIds: readonly string[];
  optionNames?: Readonly<Record<string, string>>;
  stockOverride?: boolean;
}

export interface SellableMenuItem {
  id: string;
  isCombo?: boolean;
  comboComponents?: ReadonlyArray<{ menuItemId: string }>;
}

/**
 * Auto-86 (inventory-brief §5.3, §6.6, BE-INV-08).
 *
 * `catalog_stock_state` holds the dishes and options a stock level makes
 * low or out. It is recomputed inside every committing movement's
 * transaction for the recipes that touch the moved items, so a menu read
 * never computes it. A missing row means "ok".
 */
@Injectable()
export class StockAvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Recompute the states of the recipes that touch these inventory items (or
   * belong to these menu items, or all of them). Returns the rows whose state
   * changed, for the `catalog:stock_state` event after commit.
   *
   * Scope of a stock movement: a moved ingredient on an item's **base**
   * recipe restates the whole item (its scale options are the base × their
   * factor, and every option reads the base's "Stop selling when out"); on
   * an item's own **option** recipe (a CAT-9 variant's stock link, an
   * add-on) only that option's row; on a library option, that option.
   * Selling one variant never rewrites its sibling variants' rows.
   *
   * `known`: catalog recipes the caller already loaded in this transaction
   * (the order consumption pin) and the scope it loaded them for. When they
   * cover the restate they are reused: after the lock one statement checks
   * the scope's recipes are still exactly those (ids + `updated_at`, which
   * moves on every save; a line edit always saves its recipe) and one reads
   * the ingredients' current stock. On any difference the recipes are
   * loaded afresh, as without `known`.
   */
  async recompute(
    tx: Db,
    businessId: string,
    scope: {
      inventoryItemIds?: readonly string[];
      menuItemIds?: readonly string[];
      /** Library (modifier-group) option ids. */
      libraryOptionIds?: readonly string[];
      all?: boolean;
    },
    lowThreshold: number,
    known?: KnownRecipes,
  ): Promise<CatalogStockStateChange[]> {
    const menuItemIds = new Set(scope.menuItemIds ?? []);
    const libraryOptionIds = new Set<string>(scope.libraryOptionIds ?? []);
    /** Item → its own option ids touched (the item itself is not). */
    const itemOptions = new Map<string, Set<string>>();
    if (!scope.all && scope.inventoryItemIds?.length) {
      const hits = await tx.recipe.findMany({
        where: {
          businessId,
          lines: {
            some: {
              businessId,
              inventoryItemId: { in: [...scope.inventoryItemIds] },
            },
          },
        },
        select: { menuItemId: true, optionId: true },
      });
      for (const h of hits) {
        if (h.menuItemId && h.optionId) {
          const set = itemOptions.get(h.menuItemId) ?? new Set<string>();
          set.add(h.optionId);
          itemOptions.set(h.menuItemId, set);
        } else if (h.menuItemId) menuItemIds.add(h.menuItemId);
        else if (h.optionId) libraryOptionIds.add(h.optionId);
      }
    }
    // A whole item already covers its options.
    for (const id of menuItemIds) itemOptions.delete(id);
    if (
      !scope.all &&
      menuItemIds.size === 0 &&
      libraryOptionIds.size === 0 &&
      itemOptions.size === 0
    )
      return [];

    // One restate at a time per business: two sales on different
    // ingredients of the same dish would otherwise each read the other's
    // stock before it commits, and the last write would keep a stale state.
    // Taken last in the caller's transaction, after its row locks; the stock
    // reads below run after it, so they see what committed.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalog_stock_state:${businessId}`}))`;

    const recipeScope: CatalogRecipeScope | null = scope.all
      ? null
      : {
          menuItemIds: [...menuItemIds],
          optionIds: [...libraryOptionIds],
          itemOptions: new Map(
            [...itemOptions].map(([id, opts]) => [id, [...opts]]),
          ),
        };
    const recipes =
      (recipeScope && known
        ? await StockAvailabilityService.reuse(
            tx,
            businessId,
            recipeScope,
            known,
          )
        : null) ?? (await loadStockRecipes(tx, businessId, recipeScope));
    // An item loaded only for its options' sake (its base recipe) keeps its
    // own row as it is: only the touched rows are restated.
    const inScope = (menuItemId: string, optionId: string) =>
      !recipeScope ||
      (menuItemId === ''
        ? libraryOptionIds.has(optionId)
        : menuItemIds.has(menuItemId) ||
          (optionId !== '' && !!itemOptions.get(menuItemId)?.has(optionId)));
    const desired = new Map(
      [...computeStates(recipes, lowThreshold)].filter(([, d]) =>
        inScope(d.menuItemId, d.optionId),
      ),
    );

    const existing = await tx.catalogStockState.findMany({
      where: scope.all
        ? { businessId }
        : {
            businessId,
            OR: [
              ...(menuItemIds.size
                ? [{ menuItemId: { in: [...menuItemIds] } }]
                : []),
              ...(libraryOptionIds.size
                ? [{ menuItemId: '', optionId: { in: [...libraryOptionIds] } }]
                : []),
              ...[...itemOptions].map(([menuItemId, opts]) => ({
                menuItemId,
                optionId: { in: [...opts] },
              })),
            ],
          },
    });
    const before = new Map(
      existing.map((r) => [stockStateKey(r.menuItemId, r.optionId), r]),
    );

    const changes: CatalogStockStateChange[] = [];
    const ordered = [...desired].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const [key, d] of ordered) {
      const prev = before.get(key);
      const prevState = prev?.state ?? 'ok';
      before.delete(key);
      const portions = d.result.portions;
      if (portions === null) {
        if (prev) {
          await tx.catalogStockState.delete({
            where: {
              businessId_menuItemId_optionId: {
                businessId,
                menuItemId: d.menuItemId,
                optionId: d.optionId,
              },
            },
          });
          if (prev.state !== 'ok') {
            changes.push({
              menuItemId: d.menuItemId,
              optionId: d.optionId,
              state: 'ok',
              portions: null,
            });
          }
        }
        continue;
      }
      const data = {
        portions: portions.toFixed(3),
        state: d.state,
        limitingItemId: d.result.limitingItemId,
      };
      const unchanged =
        !!prev &&
        prev.state === d.state &&
        dec(prev.portions).eq(portions) &&
        prev.limitingItemId === d.result.limitingItemId;
      if (unchanged) continue;
      await tx.catalogStockState.upsert({
        where: {
          businessId_menuItemId_optionId: {
            businessId,
            menuItemId: d.menuItemId,
            optionId: d.optionId,
          },
        },
        create: {
          businessId,
          menuItemId: d.menuItemId,
          optionId: d.optionId,
          ...data,
        },
        update: data,
      });
      if (prevState !== d.state) {
        changes.push({
          menuItemId: d.menuItemId,
          optionId: d.optionId,
          state: d.state,
          portions: portions.toNumber(),
        });
      }
    }
    // Rows whose recipe is gone (deleted, or no longer touches stock).
    for (const stale of before.values()) {
      await tx.catalogStockState.delete({
        where: {
          businessId_menuItemId_optionId: {
            businessId,
            menuItemId: stale.menuItemId,
            optionId: stale.optionId,
          },
        },
      });
      if (stale.state !== 'ok') {
        changes.push({
          menuItemId: stale.menuItemId,
          optionId: stale.optionId,
          state: 'ok',
          portions: null,
        });
      }
    }
    return changes;
  }

  /**
   * The `known` recipes of this scope with their ingredients' current stock,
   * or null when they don't cover the scope or its recipes changed since
   * they were read (one added, removed or saved).
   */
  private static async reuse(
    tx: Db,
    businessId: string,
    scope: CatalogRecipeScope,
    known: KnownRecipes,
  ): Promise<StockRecipe[] | null> {
    const covered =
      scope.menuItemIds.every((id) => known.menuItemIds.includes(id)) &&
      [...(scope.itemOptions?.keys() ?? [])].every((id) =>
        known.menuItemIds.includes(id),
      ) &&
      scope.optionIds.every((id) => known.optionIds.includes(id));
    if (!covered) return null;
    const mine = known.recipes.filter((r) => inCatalogRecipeScope(r, scope));
    const now = await tx.recipe.findMany({
      where: catalogRecipeWhere(businessId, scope),
      select: { id: true, updatedAt: true, version: true },
    });
    // `version` moves on every line change, `updated_at` on every save.
    const saved = new Map(
      mine.map((r) => [r.id, `${r.version}@${r.updatedAt.getTime()}`]),
    );
    if (
      now.length !== mine.length ||
      now.some(
        (r) => saved.get(r.id) !== `${r.version}@${r.updatedAt.getTime()}`,
      )
    )
      return null;
    const ids = [
      ...new Set(mine.flatMap((r) => r.lines.map((l) => l.inventoryItemId))),
    ];
    if (ids.length === 0) return [...mine];
    const rows = await tx.inventoryItem.findMany({
      where: { businessId, id: { in: ids } },
      select: {
        id: true,
        stockBase: true,
        trackStock: true,
        isActive: true,
        gatesAvailability: true,
        yieldPct: true,
      },
    });
    const fresh = new Map(rows.map((i) => [i.id, i]));
    if (ids.some((id) => !fresh.has(id))) return null;
    // Copies: the caller's recipes stay as it read them.
    return mine.map((r) => ({
      ...r,
      lines: r.lines.map((l) => ({
        ...l,
        inventoryItem: {
          ...l.inventoryItem,
          ...fresh.get(l.inventoryItemId),
        },
      })),
    }));
  }

  /**
   * Every stored state of a business, keyed by {@link stockStateKey}; with
   * `keys`, only the states those keys can name (RX-17: an order's lines
   * read their own states, not the whole catalog's, so the gate costs the
   * same at 20k variants as at 10). An index range on the primary key
   * `(business_id, menu_item_id, option_id)`.
   */
  async statesFor(
    businessId: string,
    db: Pick<Prisma.TransactionClient, 'catalogStockState'> = this.prisma,
    keys?: StateKeys,
  ): Promise<Map<string, StockStateEntry>> {
    const rows = await db.catalogStockState.findMany({
      where: keys ? stateKeysWhere(businessId, keys) : { businessId },
    });
    return new Map(
      rows.map((r) => [
        stockStateKey(r.menuItemId, r.optionId),
        {
          state: r.state as CatalogStockState,
          portions: dec(r.portions).toNumber(),
          limitingItemId: r.limitingItemId,
        },
      ]),
    );
  }

  /**
   * The channel gate (D5). With the feature off or the channel's mode `off`
   * this reads nothing beyond the business row. An `out` line on a `block`
   * channel (QR/online) is a 409 `ITEM_OUT_OF_STOCK`; on POS (`warn`) it is
   * a 409 with `overridable: true` until the line carries `stockOverride`.
   * Returns the line indexes sold over an out state (audited by the caller).
   */
  async checkLines(
    businessId: string,
    channel: AvailabilityChannel,
    lines: readonly SellableLine[],
    menuItems: ReadonlyMap<string, SellableMenuItem>,
    /** The business's flags when the caller already read its row (perf PR 2). */
    knownFlags?: InventoryFlags,
  ): Promise<{ overridden: number[] }> {
    const flags =
      knownFlags ?? (await loadInventoryFlags(this.prisma, businessId));
    const mode = flags.settings.availability[channel];
    if (!flags.enabled || mode === 'off' || lines.length === 0)
      return { overridden: [] };

    // Only the states `outHit` can consult for these lines (RX-17).
    const states = await this.statesFor(
      businessId,
      this.prisma,
      lineStateKeys(lines, menuItems),
    );
    if (![...states.values()].some((s) => s.state === 'out'))
      return { overridden: [] };

    const overridden: number[] = [];
    for (const line of lines) {
      const hit = outHit(line, states, menuItems);
      if (!hit) continue;
      const verdict = verdictFor('out', mode);
      if (verdict === 'allow') continue;
      if (verdict === 'warn' && channel !== 'pos') continue;
      if (verdict === 'warn' && line.stockOverride) {
        overridden.push(line.lineIndex);
        continue;
      }
      const what = hit.optionId
        ? `${line.optionNames?.[hit.optionId] ?? 'An option'} on ${line.name}`
        : line.name;
      throw new ConflictException({
        code: 'ITEM_OUT_OF_STOCK',
        message:
          verdict === 'warn'
            ? `Stock says ${what} is out. Sell it anyway?`
            : `${what} just sold out. Remove it from your cart to continue.`,
        details: {
          lineIndex: line.lineIndex,
          menuItemId: line.menuItemId,
          optionId: hit.optionId,
          overridable: verdict === 'warn',
          // Names for the client's sentence in the UI language (i18n §3.4).
          item: line.name,
          ...(hit.optionId &&
            line.optionNames?.[hit.optionId] && {
              option: line.optionNames[hit.optionId],
            }),
          // Staff only: customers never see an ingredient id.
          ...(channel === 'pos' && { limitingItemId: hit.limitingItemId }),
        },
      });
    }
    return { overridden };
  }
}

/** The menu items and options whose stock states a read needs. */
export interface StateKeys {
  menuItemIds: readonly string[];
  optionIds: readonly string[];
}

/**
 * The keys {@link outHit} consults for `lines`: each line's item, its combo
 * components (to `MAX_RECIPE_DEPTH`, as the walk), and its options both on
 * the item and as library options (`''` item). Pure.
 */
export function lineStateKeys(
  lines: readonly SellableLine[],
  menuItems: ReadonlyMap<string, SellableMenuItem>,
): StateKeys {
  const items = new Set<string>();
  const options = new Set<string>();
  // Shallowest depth each id was expanded at: a shared component is walked
  // once (deeper visits can't add keys a shallower one didn't).
  const expanded = new Map<string, number>();
  const visit = (id: string, depth: number) => {
    items.add(id);
    const seen = expanded.get(id);
    if (seen !== undefined && seen <= depth) return;
    expanded.set(id, depth);
    const mi = menuItems.get(id);
    if (!mi?.isCombo || depth >= MAX_RECIPE_DEPTH) return;
    for (const c of mi.comboComponents ?? []) visit(c.menuItemId, depth + 1);
  };
  for (const line of lines) {
    visit(line.menuItemId, 0);
    for (const o of line.optionIds) options.add(o);
  }
  return { menuItemIds: [...items], optionIds: [...options] };
}

/**
 * `where` for the states of `keys`: an item's own state (`option_id = ''`)
 * and its options', plus library options (`menu_item_id = ''`).
 */
export function stateKeysWhere(
  businessId: string,
  keys: StateKeys,
): Prisma.CatalogStockStateWhereInput {
  const optionIds = [...keys.optionIds, ''];
  return {
    businessId,
    OR: [
      {
        menuItemId: { in: [...keys.menuItemIds] },
        optionId: { in: optionIds },
      },
      ...(keys.optionIds.length
        ? [{ menuItemId: '', optionId: { in: [...keys.optionIds] } }]
        : []),
    ],
  };
}

function outHit(
  line: SellableLine,
  states: ReadonlyMap<string, StockStateEntry>,
  menuItems: ReadonlyMap<string, SellableMenuItem>,
): { optionId: string | null; limitingItemId: string | null } | null {
  const item = states.get(stockStateKey(line.menuItemId));
  if (item?.state === 'out')
    return { optionId: null, limitingItemId: item.limitingItemId };
  if (!item) {
    // A combo with no recipe of its own is out when a component is.
    const walk = (id: string, depth: number): StockStateEntry | null => {
      const mi = menuItems.get(id);
      if (!mi?.isCombo || depth >= MAX_RECIPE_DEPTH) return null;
      for (const c of mi.comboComponents ?? []) {
        const s = states.get(stockStateKey(c.menuItemId));
        if (s?.state === 'out') return s;
        if (!s) {
          const deeper = walk(c.menuItemId, depth + 1);
          if (deeper) return deeper;
        }
      }
      return null;
    };
    const comp = walk(line.menuItemId, 0);
    if (comp) return { optionId: null, limitingItemId: comp.limitingItemId };
  }
  for (const optionId of line.optionIds) {
    const s =
      states.get(stockStateKey(line.menuItemId, optionId)) ??
      states.get(stockStateKey('', optionId));
    if (s?.state === 'out')
      return { optionId, limitingItemId: s.limitingItemId };
  }
  return null;
}

const gatingOf = (r: StockRecipe): GatingLine[] =>
  r.lines.map((l) => ({
    inventoryItemId: l.inventoryItemId,
    qtyBase: l.qtyBase,
    yieldPct: effectiveYield(l),
    stockBase: l.inventoryItem.stockBase,
    trackStock: l.inventoryItem.trackStock && l.inventoryItem.isActive,
    gatesAvailability: l.inventoryItem.gatesAvailability,
  }));

/** Pure: the state row each loaded recipe implies. */
export function computeStates(
  recipes: readonly StockRecipe[],
  lowThreshold: number,
): Map<
  string,
  {
    menuItemId: string;
    optionId: string;
    result: PortionResult;
    state: CatalogStockState;
  }
> {
  const base = new Map<string, StockRecipe>();
  for (const r of recipes) {
    if (r.ownerType === 'catalog_item' && r.menuItemId && !r.optionId)
      base.set(r.menuItemId, r);
  }
  const out = new Map<
    string,
    {
      menuItemId: string;
      optionId: string;
      result: PortionResult;
      state: CatalogStockState;
    }
  >();
  const put = (
    menuItemId: string,
    optionId: string,
    result: PortionResult,
    stopWhenOut: boolean,
  ) =>
    out.set(stockStateKey(menuItemId, optionId), {
      menuItemId,
      optionId,
      result,
      state: stockStateFor(result, lowThreshold, stopWhenOut),
    });

  for (const r of recipes) {
    if (r.ownerType === 'catalog_item' && r.menuItemId && !r.optionId) {
      put(r.menuItemId, '', portionsFor(gatingOf(r)), r.stopWhenOut);
      continue;
    }
    if (r.ownerType !== 'catalog_option' || !r.optionId) continue;
    const itemBase = r.menuItemId ? base.get(r.menuItemId) : undefined;
    const stop = itemBase?.stopWhenOut ?? true;
    if (r.mode === 'scale') {
      if (!r.menuItemId || !itemBase || !r.scaleFactor) continue;
      put(
        r.menuItemId,
        r.optionId,
        portionsFor(gatingOf(itemBase), r.scaleFactor),
        stop,
      );
    } else {
      put(r.menuItemId ?? '', r.optionId, portionsFor(gatingOf(r)), stop);
    }
  }
  return out;
}
