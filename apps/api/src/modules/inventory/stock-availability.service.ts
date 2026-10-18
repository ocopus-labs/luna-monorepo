import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  MAX_RECIPE_DEPTH,
  type AvailabilityChannel,
  type CatalogStockState,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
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
  effectiveYield,
  loadCatalogRecipes,
  type LoadedRecipe,
} from './recipe-book';
import { loadInventoryFlags, type InventoryFlags } from './inventory-flags';

type Db = Pick<
  Prisma.TransactionClient,
  'recipe' | 'recipeLine' | 'catalogStockState' | 'restaurant' | '$executeRaw'
>;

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
   * Recompute the states of every recipe that touches these inventory items
   * (or belongs to these menu items, or all of them). Returns the rows whose
   * state changed, for the `catalog:stock_state` event after commit.
   */
  async recompute(
    tx: Db,
    restaurantId: string,
    scope: {
      inventoryItemIds?: readonly string[];
      menuItemIds?: readonly string[];
      /** Library (modifier-group) option ids. */
      libraryOptionIds?: readonly string[];
      all?: boolean;
    },
    lowThreshold: number,
  ): Promise<CatalogStockStateChange[]> {
    const menuItemIds = new Set(scope.menuItemIds ?? []);
    const libraryOptionIds = new Set<string>(scope.libraryOptionIds ?? []);
    if (!scope.all && scope.inventoryItemIds?.length) {
      const hits = await tx.recipeLine.findMany({
        where: {
          restaurantId,
          inventoryItemId: { in: [...scope.inventoryItemIds] },
        },
        select: { recipe: { select: { menuItemId: true, optionId: true } } },
      });
      for (const h of hits) {
        if (h.recipe.menuItemId) menuItemIds.add(h.recipe.menuItemId);
        else if (h.recipe.optionId) libraryOptionIds.add(h.recipe.optionId);
      }
    }
    if (!scope.all && menuItemIds.size === 0 && libraryOptionIds.size === 0)
      return [];

    // One restate at a time per business: two sales on different
    // ingredients of the same dish would otherwise each read the other's
    // stock before it commits, and the last write would keep a stale state.
    // Taken last in the caller's transaction, after its row locks; the stock
    // reads below run after it, so they see what committed.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalog_stock_state:${restaurantId}`}))`;

    const recipes = await loadCatalogRecipes(
      tx,
      restaurantId,
      scope.all
        ? null
        : { menuItemIds: [...menuItemIds], optionIds: [...libraryOptionIds] },
    );
    const desired = computeStates(recipes, lowThreshold);

    const existing = await tx.catalogStockState.findMany({
      where: scope.all
        ? { restaurantId }
        : {
            restaurantId,
            OR: [
              ...(menuItemIds.size
                ? [{ menuItemId: { in: [...menuItemIds] } }]
                : []),
              ...(libraryOptionIds.size
                ? [{ menuItemId: '', optionId: { in: [...libraryOptionIds] } }]
                : []),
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
              restaurantId_menuItemId_optionId: {
                restaurantId,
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
          restaurantId_menuItemId_optionId: {
            restaurantId,
            menuItemId: d.menuItemId,
            optionId: d.optionId,
          },
        },
        create: {
          restaurantId,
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
          restaurantId_menuItemId_optionId: {
            restaurantId,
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

  /** Every stored state of a business, keyed by {@link stockStateKey}. */
  async statesFor(
    restaurantId: string,
    db: Pick<Prisma.TransactionClient, 'catalogStockState'> = this.prisma,
  ): Promise<Map<string, StockStateEntry>> {
    const rows = await db.catalogStockState.findMany({
      where: { restaurantId },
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
    restaurantId: string,
    channel: AvailabilityChannel,
    lines: readonly SellableLine[],
    menuItems: ReadonlyMap<string, SellableMenuItem>,
    /** The business's flags when the caller already read its row (perf PR 2). */
    knownFlags?: InventoryFlags,
  ): Promise<{ overridden: number[] }> {
    const flags =
      knownFlags ?? (await loadInventoryFlags(this.prisma, restaurantId));
    const mode = flags.settings.availability[channel];
    if (!flags.enabled || mode === 'off' || lines.length === 0)
      return { overridden: [] };

    const states = await this.statesFor(restaurantId);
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

const gatingOf = (r: LoadedRecipe): GatingLine[] =>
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
  recipes: readonly LoadedRecipe[],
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
  const base = new Map<string, LoadedRecipe>();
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
