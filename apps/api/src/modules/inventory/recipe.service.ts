import {
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  MAX_RECIPE_LINES,
  variantLabel,
  type BaseUnit,
  type RecipeMode,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { readMenu, readPricingMenu } from 'src/modules/catalog';
import {
  dec,
  foodCostPct,
  grossForYield,
  lineCost,
  recipeCost,
  roundMoney,
  roundQty,
  toBase,
  ZERO,
} from 'src/lib/inventory';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  effectiveYield,
  loadCatalogRecipes,
  RECIPE_LINE_INCLUDE,
  recipeBookOf,
  type LoadedRecipe,
} from './recipe-book';
import { loadInventoryFlags } from './inventory-flags';
import { StockAvailabilityService } from './stock-availability.service';
import type {
  RecipeLineInputDto,
  SaveItemRecipeDto,
  SaveOptionRecipeDto,
} from './dto/recipe.dto';

/** A menu JSON item, as recipes read it. */
interface MenuItemJson {
  id: string;
  name: string;
  price: number;
  isCombo?: boolean;
  comboComponents?: { menuItemId: string; quantity: number }[];
  modifiers?: {
    sizes?: { id: string; name: string }[];
    spiceLevels?: { id: string; name: string }[];
    addOns?: { id: string; name: string }[];
  } | null;
  modifierGroupIds?: string[];
  /** CAT-9: variants link to stock like options (`optionId` = variant id). */
  variantAxes?: { key: string }[];
  variants?: { id: string; values?: Record<string, string> }[];
}
interface ModifierGroupJson {
  id: string;
  name: string;
  options?: { id: string; name: string }[];
}

export interface Actor {
  userId: string;
  canSeeCost: boolean;
  context?: { ipAddress?: string; userAgent?: string };
}

/**
 * Recipes on catalog items and options (inventory-brief §5.2, §6.3, D6, D7,
 * BE-INV-03, BE-INV-04, BE-INV-09). Lines convert to the ingredient's base
 * unit on write; food cost is computed on read from the current weighted
 * average (never stored). Costs are left out for roles that can't see them
 * (D19).
 */
@Injectable()
export class RecipeService {
  private readonly logger = new Logger(RecipeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * The business's catalog (CAT-6: from the rows, one statement). Live
   * items only: deleted (archived) and hidden items are absent.
   */
  private async menuOf(businessId: string) {
    const menu = await readMenu(this.prisma, businessId);
    return {
      items: menu.items as unknown as MenuItemJson[],
      groups: menu.modifierGroups as unknown as ModifierGroupJson[],
    };
  }

  /** One live catalog item (and its own option lists), or a 404. */
  private async itemOrFail(businessId: string, menuItemId: string) {
    const menu = await readPricingMenu(
      this.prisma,
      businessId,
      [menuItemId],
      0,
    );
    const item = (menu.items as unknown as MenuItemJson[]).find(
      (i) => i.id === menuItemId,
    );
    if (!item) throw new NotFoundException('Catalog item not found');
    return { item };
  }

  /**
   * Item-own options (sizes, spice levels, add-ons) and (CAT-9) variants,
   * id → name + slot.
   */
  private static ownOptions(item: MenuItemJson) {
    const out = new Map<
      string,
      { name: string; slot: 'size' | 'spiceLevel' | 'addOn' | 'variant' }
    >();
    for (const v of item.variants ?? [])
      out.set(v.id, {
        name: variantLabel(item, { id: v.id, values: v.values }),
        slot: 'variant',
      });
    for (const o of item.modifiers?.sizes ?? [])
      out.set(o.id, { name: o.name, slot: 'size' });
    for (const o of item.modifiers?.spiceLevels ?? [])
      out.set(o.id, { name: o.name, slot: 'spiceLevel' });
    for (const o of item.modifiers?.addOns ?? [])
      out.set(o.id, { name: o.name, slot: 'addOn' });
    return out;
  }

  // ── Reads ────────────────────────────────────────────────────────────

  /** The item's base recipe and its own option recipes, with costing when allowed. */
  async getItemRecipe(
    businessId: string,
    menuItemId: string,
    actor: Pick<Actor, 'canSeeCost'>,
  ) {
    const { item } = await this.itemOrFail(businessId, menuItemId);
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId,
        ownerType: { in: ['catalog_item', 'catalog_option'] },
      },
      include: RECIPE_LINE_INCLUDE,
    });
    const own = RecipeService.ownOptions(item);
    const base =
      recipes.find((r) => r.ownerType === 'catalog_item' && !r.optionId) ??
      null;
    const options = recipes
      .filter(
        (r) =>
          r.ownerType === 'catalog_option' && r.optionId && own.has(r.optionId),
      )
      .map((r) => ({
        ...this.recipeView(r, actor.canSeeCost),
        optionName: own.get(r.optionId!)!.name,
        slot: own.get(r.optionId!)!.slot,
      }));
    return {
      menuItemId,
      stopWhenOut: base?.stopWhenOut ?? true,
      needsReview: base?.needsReview ?? false,
      base: base ? this.recipeView(base, actor.canSeeCost) : null,
      options,
      ...(actor.canSeeCost && {
        costing: await this.costingFor(businessId, item, recipes),
      }),
    };
  }

  /** Recipes of one modifier group's options (library options, D7). */
  async getGroupRecipes(
    businessId: string,
    groupId: string,
    actor: Pick<Actor, 'canSeeCost'>,
  ) {
    const menu = await this.menuOf(businessId);
    const group = menu.groups.find((g) => g.id === groupId);
    if (!group) throw new NotFoundException('Modifier group not found');
    const optionIds = (group.options ?? []).map((o) => o.id);
    const recipes = optionIds.length
      ? await this.prisma.recipe.findMany({
          where: {
            businessId,
            ownerType: 'catalog_option',
            menuItemId: null,
            optionId: { in: optionIds },
          },
          include: RECIPE_LINE_INCLUDE,
        })
      : [];
    return {
      groupId,
      options: recipes.map((r) => ({
        ...this.recipeView(r, actor.canSeeCost),
        optionName: group.options?.find((o) => o.id === r.optionId)?.name ?? '',
      })),
    };
  }

  private recipeView(r: LoadedRecipe, canSeeCost: boolean) {
    return {
      id: r.id,
      optionId: r.optionId,
      mode: r.mode as RecipeMode,
      scaleFactor: r.scaleFactor?.toFixed(3) ?? null,
      version: r.version,
      needsReview: r.needsReview,
      updatedAt: r.updatedAt.toISOString(),
      lines: r.lines.map((l) => {
        const y = effectiveYield(l);
        const gross = roundQty(grossForYield(l.qtyBase, y));
        return {
          id: l.id,
          inventoryItemId: l.inventoryItemId,
          name: l.inventoryItem.name,
          kind: l.inventoryItem.kind,
          baseUnit: l.inventoryItem.baseUnit,
          displayUnit: l.inventoryItem.displayUnit,
          archived: !l.inventoryItem.isActive,
          trackStock: l.inventoryItem.trackStock,
          qty: l.qty.toFixed(3),
          unit: l.unit,
          qtyBase: l.qtyBase.toFixed(3),
          grossBase: gross.toFixed(3),
          yieldPct: y.toFixed(2),
          yieldPctOverride: l.yieldPctOverride?.toFixed(2) ?? null,
          ...(canSeeCost && {
            avgCostBase: l.inventoryItem.avgCostBase.toFixed(6),
            lineCost: roundMoney(
              lineCost({
                inventoryItemId: l.inventoryItemId,
                qtyBase: l.qtyBase,
                yieldPct: y,
                avgCostBase: l.inventoryItem.avgCostBase,
              }),
            ).toFixed(2),
          }),
        };
      }),
    };
  }

  private async costingFor(
    businessId: string,
    item: MenuItemJson,
    own: readonly LoadedRecipe[],
  ) {
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const target = flags.settings.foodCostTargetPct;
    const price = dec(item.price ?? 0);
    // A combo without its own recipe costs as its components.
    const base = own.find((r) => r.ownerType === 'catalog_item' && !r.optionId);
    let foodCost = ZERO;
    let source: 'recipe' | 'components' | 'none' = 'none';
    if (base) {
      foodCost = recipeCost(
        base.lines.map((l) => ({
          inventoryItemId: l.inventoryItemId,
          qtyBase: l.qtyBase,
          yieldPct: effectiveYield(l),
          avgCostBase: l.inventoryItem.avgCostBase,
        })),
      );
      source = 'recipe';
    } else if (item.isCombo && item.comboComponents?.length) {
      const recipes = await loadCatalogRecipes(this.prisma, businessId, {
        menuItemIds: item.comboComponents.map((c) => c.menuItemId),
        optionIds: [],
      });
      const book = recipeBookOf(recipes);
      for (const c of item.comboComponents) {
        const r = book.baseRecipe(c.menuItemId);
        if (!r) continue;
        foodCost = foodCost.add(
          recipeCost(
            r.lines.map((l) => ({
              inventoryItemId: l.inventoryItemId,
              qtyBase: l.qtyBase,
              yieldPct: effectiveYield(l),
              avgCostBase: l.inventoryItem.avgCostBase,
            })),
            c.quantity || 1,
          ),
        );
        source = 'components';
      }
    }
    const pct = foodCostPct(foodCost, price);
    const options = own
      .filter((r) => r.ownerType === 'catalog_option' && r.optionId)
      .map((r) => {
        const linesCost = recipeCost(
          r.lines.map((l) => ({
            inventoryItemId: l.inventoryItemId,
            qtyBase: l.qtyBase,
            yieldPct: effectiveYield(l),
            avgCostBase: l.inventoryItem.avgCostBase,
          })),
        );
        const delta =
          r.mode === 'scale' && r.scaleFactor
            ? roundMoney(foodCost.mul(dec(r.scaleFactor).sub(1)))
            : r.mode === 'replace'
              ? linesCost.sub(foodCost)
              : linesCost;
        return {
          optionId: r.optionId!,
          mode: r.mode,
          costDelta: delta.toFixed(2),
        };
      });
    return {
      price: price.toFixed(2),
      foodCost: roundMoney(foodCost).toFixed(2),
      foodCostPct: pct?.toFixed(1) ?? null,
      margin: roundMoney(price.sub(foodCost)).toFixed(2),
      targetPct: target,
      high: pct !== null && pct.gt(target),
      source,
      options,
    };
  }

  async getCosting(businessId: string, menuItemId: string) {
    const { item } = await this.itemOrFail(businessId, menuItemId);
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId,
        ownerType: { in: ['catalog_item', 'catalog_option'] },
      },
      include: RECIPE_LINE_INCLUDE,
    });
    return {
      menuItemId,
      ...(await this.costingFor(businessId, item, recipes)),
    };
  }

  /**
   * One row per catalog item for the catalog list (BE-INV-09): recipe
   * coverage, the review flag, the stock state and, for roles that see
   * costs, food cost and its % of price.
   */
  async catalogSummary(businessId: string, actor: Pick<Actor, 'canSeeCost'>) {
    const [menu, recipes, states] = await Promise.all([
      this.menuOf(businessId),
      loadCatalogRecipes(this.prisma, businessId, null),
      this.availability.statesFor(businessId),
    ]);
    const book = recipeBookOf(recipes);
    const costOf = (id: string, depth = 0): Prisma.Decimal | null => {
      const r = book.baseRecipe(id);
      if (r)
        return recipeCost(
          r.lines.map((l) => ({
            inventoryItemId: l.inventoryItemId,
            qtyBase: l.qtyBase,
            yieldPct: effectiveYield(l),
            avgCostBase: l.inventoryItem.avgCostBase,
          })),
        );
      const mi = menu.items.find((i) => i.id === id);
      if (!mi?.isCombo || depth >= 3) return null;
      let sum: Prisma.Decimal | null = null;
      for (const c of mi.comboComponents ?? []) {
        const v = costOf(c.menuItemId, depth + 1);
        if (v) sum = (sum ?? ZERO).add(v.mul(c.quantity || 1));
      }
      return sum;
    };
    return {
      items: menu.items.map((mi) => {
        const r = book.baseRecipe(mi.id);
        const s = states.get(`${mi.id}\u0000`);
        const cost = actor.canSeeCost ? costOf(mi.id) : null;
        const pct = cost ? foodCostPct(cost, mi.price ?? 0) : null;
        return {
          menuItemId: mi.id,
          hasRecipe: !!r || (!!mi.isCombo && !!costOf(mi.id)),
          needsReview: r?.needsReview ?? false,
          stopWhenOut: r?.stopWhenOut ?? true,
          stockState: s?.state ?? 'ok',
          portions: s?.portions ?? null,
          ...(actor.canSeeCost && {
            foodCost: cost ? roundMoney(cost).toFixed(2) : null,
            foodCostPct: pct?.toFixed(1) ?? null,
          }),
        };
      }),
    };
  }

  /** Recipe lines naming one ingredient ("Used in", read-only). */
  async usedIn(businessId: string, inventoryItemId: string) {
    const exists = await this.prisma.inventoryItem.findFirst({
      where: { id: inventoryItemId, businessId },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Inventory item not found');
    const [lines, menu] = await Promise.all([
      this.prisma.recipeLine.findMany({
        where: { businessId, inventoryItemId },
        include: {
          recipe: {
            select: {
              id: true,
              ownerType: true,
              menuItemId: true,
              optionId: true,
              mode: true,
              inventoryItemId: true,
            },
          },
        },
      }),
      this.menuOf(businessId),
    ]);
    // A prep item made from this ingredient (D18): "Used in Makhani gravy".
    const prepIds = [
      ...new Set(
        lines
          .filter((l) => l.recipe.ownerType === 'prep_item')
          .map((l) => l.recipe.inventoryItemId)
          .filter((id): id is string => !!id),
      ),
    ];
    const prepName = new Map(
      (prepIds.length
        ? await this.prisma.inventoryItem.findMany({
            where: { businessId, id: { in: prepIds } },
            select: { id: true, name: true },
          })
        : []
      ).map((p) => [p.id, p.name]),
    );
    const itemName = new Map(menu.items.map((i) => [i.id, i.name]));
    const optionName = new Map<string, string>();
    for (const i of menu.items)
      for (const [id, o] of RecipeService.ownOptions(i))
        optionName.set(`${i.id}\u0000${id}`, o.name);
    for (const g of menu.groups)
      for (const o of g.options ?? [])
        optionName.set(`\u0000${o.id}`, `${o.name} (${g.name})`);
    return {
      items: lines
        .map((l) => ({
          recipeId: l.recipe.id,
          ownerType: l.recipe.ownerType,
          menuItemId: l.recipe.menuItemId,
          menuItemName: l.recipe.menuItemId
            ? (itemName.get(l.recipe.menuItemId) ?? null)
            : null,
          optionId: l.recipe.optionId,
          optionName: l.recipe.optionId
            ? (optionName.get(
                `${l.recipe.menuItemId ?? ''}\u0000${l.recipe.optionId}`,
              ) ?? null)
            : null,
          mode: l.recipe.mode,
          prepItemId:
            l.recipe.ownerType === 'prep_item'
              ? l.recipe.inventoryItemId
              : null,
          prepItemName:
            l.recipe.ownerType === 'prep_item' && l.recipe.inventoryItemId
              ? (prepName.get(l.recipe.inventoryItemId) ?? null)
              : null,
          qty: l.qty.toFixed(3),
          unit: l.unit,
          qtyBase: l.qtyBase.toFixed(3),
        }))
        // A recipe on an item since deleted from the catalog isn't "used in".
        .filter((u) => !u.menuItemId || u.menuItemName !== null),
    };
  }

  // ── Writes ───────────────────────────────────────────────────────────

  /** Validate lines against this tenant's ingredients and convert to base. */
  private async resolveLines(
    tx: Prisma.TransactionClient,
    businessId: string,
    lines: readonly RecipeLineInputDto[],
    path: string,
  ) {
    if (lines.length > MAX_RECIPE_LINES) {
      throw new UnprocessableEntityException({
        code: 'RECIPE_INGREDIENT_INVALID',
        message: `A recipe can have at most ${MAX_RECIPE_LINES} ingredients.`,
        details: { path },
      });
    }
    const ids = [...new Set(lines.map((l) => l.inventoryItemId))];
    if (ids.length !== lines.length) {
      const seen = new Set<string>();
      const lineIndex = lines.findIndex((l) =>
        seen.has(l.inventoryItemId)
          ? true
          : (seen.add(l.inventoryItemId), false),
      );
      throw new UnprocessableEntityException({
        code: 'RECIPE_INGREDIENT_INVALID',
        message:
          'The same ingredient is in this recipe twice. Combine the rows.',
        details: { path, lineIndex, reason: 'duplicate' },
      });
    }
    const found = ids.length
      ? await tx.inventoryItem.findMany({
          where: { id: { in: ids }, businessId, isActive: true },
          select: {
            id: true,
            name: true,
            baseUnit: true,
            units: { select: { name: true, factorBase: true } },
          },
        })
      : [];
    const byId = new Map(found.map((f) => [f.id, f]));
    return lines.map((l, lineIndex) => {
      const ing = byId.get(l.inventoryItemId);
      if (!ing) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_INGREDIENT_INVALID',
          message:
            'That ingredient no longer exists or is archived. Pick another.',
          details: { path, lineIndex, inventoryItemId: l.inventoryItemId },
        });
      }
      const qtyBase = toBase(
        l.qty,
        l.unit,
        ing.baseUnit as BaseUnit,
        ing.units,
        { path, lineIndex },
      );
      if (qtyBase.lte(0)) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_INGREDIENT_INVALID',
          message: 'Each ingredient needs a quantity above zero.',
          details: { path, lineIndex },
        });
      }
      return {
        businessId,
        inventoryItemId: ing.id,
        qty: roundQty(l.qty).toFixed(3),
        unit: l.unit.trim(),
        qtyBase: qtyBase.toFixed(3),
        yieldPctOverride:
          l.yieldPctOverride != null
            ? dec(l.yieldPctOverride).toFixed(2)
            : null,
        sortOrder: lineIndex,
      };
    });
  }

  /** Upsert one recipe row and replace its lines; bumps the version on change. */
  private async writeRecipe(
    tx: Prisma.TransactionClient,
    where: {
      businessId: string;
      ownerType: string;
      menuItemId: string | null;
      optionId: string | null;
    },
    data: {
      mode: RecipeMode;
      scaleFactor: string | null;
      stopWhenOut?: boolean;
      lines: Awaited<ReturnType<RecipeService['resolveLines']>>;
    },
    userId: string,
  ) {
    const existing = await tx.recipe.findFirst({
      where,
      include: { lines: true },
    });
    const sameLines =
      existing &&
      existing.mode === data.mode &&
      (existing.scaleFactor?.toFixed(3) ?? null) ===
        (data.scaleFactor ? dec(data.scaleFactor).toFixed(3) : null) &&
      existing.lines.length === data.lines.length &&
      data.lines.every((l) => {
        const e = existing.lines.find(
          (x) => x.inventoryItemId === l.inventoryItemId,
        );
        return (
          e &&
          e.qtyBase.toFixed(3) === l.qtyBase &&
          e.unit === l.unit &&
          (e.yieldPctOverride?.toFixed(2) ?? null) === l.yieldPctOverride &&
          e.sortOrder === l.sortOrder &&
          e.qty.toFixed(3) === l.qty
        );
      });
    if (
      existing &&
      sameLines &&
      (data.stopWhenOut === undefined ||
        existing.stopWhenOut === data.stopWhenOut)
    ) {
      return existing;
    }
    // Every line change goes with this recipe update (version + updated_at):
    // the auto-86 restate trusts recipes it read earlier in a sale's
    // transaction only while both are unchanged (StockAvailabilityService
    // .recompute). Never write recipe_lines without updating the recipe.
    const recipe = existing
      ? await tx.recipe.update({
          where: { id: existing.id },
          data: {
            mode: data.mode,
            scaleFactor: data.scaleFactor,
            ...(data.stopWhenOut !== undefined && {
              stopWhenOut: data.stopWhenOut,
            }),
            // The lines changed: open orders keep their pinned version (§8).
            ...(!sameLines && {
              version: { increment: 1 },
              needsReview: false,
            }),
            updatedBy: userId,
          },
        })
      : await tx.recipe.create({
          data: {
            ...where,
            mode: data.mode,
            scaleFactor: data.scaleFactor,
            stopWhenOut: data.stopWhenOut ?? true,
            updatedBy: userId,
          },
        });
    if (!sameLines) {
      await tx.recipeLine.deleteMany({
        where: { recipeId: recipe.id, businessId: where.businessId },
      });
      if (data.lines.length) {
        await tx.recipeLine.createMany({
          data: data.lines.map((l) => ({ ...l, recipeId: recipe.id })),
        });
      }
    }
    return recipe;
  }

  /**
   * Replace an item's recipe set: the base recipe (null = no recipe) and its
   * own option recipes (options not listed lose theirs). One transaction;
   * availability is recomputed inside it.
   */
  async saveItemRecipe(
    businessId: string,
    menuItemId: string,
    dto: SaveItemRecipeDto,
    actor: Actor,
  ) {
    const { item } = await this.itemOrFail(businessId, menuItemId);
    const own = RecipeService.ownOptions(item);
    for (const [i, o] of (dto.options ?? []).entries()) {
      if (!own.has(o.optionId)) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_OPTION_INVALID',
          message: 'That option is not on this item any more. Reload the item.',
          details: { path: `options.${i}`, optionId: o.optionId },
        });
      }
      RecipeService.assertOptionShape(o, `options.${i}`);
    }
    const seen = new Set<string>();
    for (const o of dto.options ?? []) {
      if (seen.has(o.optionId)) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_OPTION_INVALID',
          message: 'An option has two recipes.',
          details: { optionId: o.optionId },
        });
      }
      seen.add(o.optionId);
    }

    const flags = await loadInventoryFlags(this.prisma, businessId);
    const changes = await this.prisma.$transaction(async (tx) => {
      const baseWhere = {
        businessId,
        ownerType: 'catalog_item',
        menuItemId,
        optionId: null,
      };
      if (dto.base && dto.base.lines.length) {
        const lines = await this.resolveLines(
          tx,
          businessId,
          dto.base.lines,
          'base',
        );
        await this.writeRecipe(
          tx,
          baseWhere,
          {
            mode: 'base',
            scaleFactor: null,
            stopWhenOut: dto.stopWhenOut,
            lines,
          },
          actor.userId,
        );
      } else {
        await tx.recipe.deleteMany({ where: baseWhere });
      }
      const keep: string[] = [];
      for (const [i, o] of (dto.options ?? []).entries()) {
        const lines =
          o.mode === 'scale'
            ? []
            : await this.resolveLines(
                tx,
                businessId,
                o.lines ?? [],
                `options.${i}`,
              );
        await this.writeRecipe(
          tx,
          {
            businessId,
            ownerType: 'catalog_option',
            menuItemId,
            optionId: o.optionId,
          },
          {
            mode: o.mode,
            scaleFactor:
              o.mode === 'scale' ? dec(o.scaleFactor!).toFixed(3) : null,
            lines,
          },
          actor.userId,
        );
        keep.push(o.optionId);
      }
      await tx.recipe.deleteMany({
        where: {
          businessId,
          ownerType: 'catalog_option',
          menuItemId,
          ...(keep.length && { optionId: { notIn: keep } }),
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'recipe.saved',
          resource: 'menu_item',
          resourceId: menuItemId,
          details: {
            itemName: item.name,
            baseLines: dto.base?.lines.length ?? 0,
            optionRecipes: keep.length,
            stopWhenOut: dto.stopWhenOut ?? null,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return this.availability.recompute(
        tx,
        businessId,
        { menuItemIds: [menuItemId] },
        flags.settings.lowPortionThreshold,
      );
    });
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);
    return this.getItemRecipe(businessId, menuItemId, actor);
  }

  private static assertOptionShape(o: SaveOptionRecipeDto, path: string) {
    if (o.mode === 'scale') {
      if (o.scaleFactor == null || !(Number(o.scaleFactor) > 0)) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_OPTION_INVALID',
          message: 'A scaled size needs a factor above zero (×1.5).',
          details: { path },
        });
      }
    } else if (!o.lines?.length) {
      throw new UnprocessableEntityException({
        code: 'RECIPE_OPTION_INVALID',
        message:
          o.mode === 'replace'
            ? 'A size with its own recipe needs at least one ingredient.'
            : 'An add-on recipe needs at least one ingredient.',
        details: { path },
      });
    }
  }

  /** A library (modifier-group) option's recipe; `null` lines body deletes it. */
  async saveGroupOptionRecipe(
    businessId: string,
    groupId: string,
    optionId: string,
    dto: SaveOptionRecipeDto | null,
    actor: Actor,
  ) {
    const menu = await this.menuOf(businessId);
    const group = menu.groups.find((g) => g.id === groupId);
    if (!group) throw new NotFoundException('Modifier group not found');
    if (!(group.options ?? []).some((o) => o.id === optionId)) {
      throw new UnprocessableEntityException({
        code: 'RECIPE_OPTION_INVALID',
        message: 'That option is not in this group any more. Reload the group.',
        details: { optionId },
      });
    }
    if (dto) {
      RecipeService.assertOptionShape(dto, 'recipe');
      if (dto.mode === 'scale') {
        throw new UnprocessableEntityException({
          code: 'RECIPE_OPTION_INVALID',
          message:
            'A shared option adds or replaces ingredients; scale a size on the item instead.',
          details: { optionId },
        });
      }
    }
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const changes = await this.prisma.$transaction(async (tx) => {
      const where = {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: null,
        optionId,
      };
      if (!dto) {
        await tx.recipe.deleteMany({ where });
      } else {
        const lines = await this.resolveLines(
          tx,
          businessId,
          dto.lines ?? [],
          'recipe',
        );
        await this.writeRecipe(
          tx,
          where,
          { mode: dto.mode, scaleFactor: null, lines },
          actor.userId,
        );
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: dto ? 'recipe.saved' : 'recipe.deleted',
          resource: 'modifier_group',
          resourceId: groupId,
          details: {
            optionId,
            mode: dto?.mode ?? null,
            lines: dto?.lines?.length ?? 0,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      // A library option is keyed '' + optionId in catalog_stock_state.
      return this.availability.recompute(
        tx,
        businessId,
        { libraryOptionIds: [optionId] },
        flags.settings.lowPortionThreshold,
      );
    });
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, businessId, changes);
    return this.getGroupRecipes(businessId, groupId, actor);
  }

  /**
   * Legacy `ingredients[]` on the catalog item body (old clients): becomes
   * the base recipe. Units convert like any recipe line.
   */
  async saveLegacyIngredients(
    businessId: string,
    menuItemId: string,
    ingredients:
      | readonly {
          inventoryItemId: string;
          quantityUsed: number;
          unit: string;
        }[]
      | null,
    userId: string,
  ) {
    // Recipes are an inventory feature (BE-INV-32): with it off, the legacy
    // field is ignored rather than writing recipes nobody can see.
    const flags = await loadInventoryFlags(this.prisma, businessId);
    // Recipes are full inventory (pricing v4), not simple stock.
    if (!flags.full) return;
    const changes = await this.prisma.$transaction(async (tx) => {
      const where = {
        businessId,
        ownerType: 'catalog_item',
        menuItemId,
        optionId: null,
      };
      const restate = () =>
        this.availability.recompute(
          tx,
          businessId,
          { menuItemIds: [menuItemId] },
          flags.settings.lowPortionThreshold,
        );
      if (!ingredients?.length) {
        await tx.recipe.deleteMany({ where });
        return restate();
      }
      const lines = await this.resolveLines(
        tx,
        businessId,
        ingredients.map((i) => ({
          inventoryItemId: i.inventoryItemId,
          qty: i.quantityUsed,
          unit: i.unit,
        })),
        'ingredients',
      );
      await this.writeRecipe(
        tx,
        where,
        { mode: 'base', scaleFactor: null, lines },
        userId,
      );
      return restate();
    });
    emitCatalogStockState(this.eventEmitter, businessId, changes);
  }

  /** A catalog item was deleted: its recipes and states go with it. */
  async deleteForMenuItem(businessId: string, menuItemId: string) {
    await this.prisma.$transaction([
      this.prisma.recipe.deleteMany({ where: { businessId, menuItemId } }),
      this.prisma.catalogStockState.deleteMany({
        where: { businessId, menuItemId },
      }),
    ]);
  }

  /** A modifier group was deleted: its options' library recipes go with it. */
  async deleteForOptions(businessId: string, optionIds: readonly string[]) {
    if (!optionIds.length) return;
    await this.prisma.$transaction([
      this.prisma.recipe.deleteMany({
        where: {
          businessId,
          menuItemId: null,
          optionId: { in: [...optionIds] },
        },
      }),
      this.prisma.catalogStockState.deleteMany({
        where: {
          businessId,
          menuItemId: '',
          optionId: { in: [...optionIds] },
        },
      }),
    ]);
  }
}
