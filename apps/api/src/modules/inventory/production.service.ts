import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  canSeeStockCost,
  MAX_RECIPE_DEPTH,
  MAX_RECIPE_LINES,
  type BaseUnit,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  dec,
  grossForYield,
  lineCost,
  movementValue,
  plannedYield,
  producedUnitCost,
  productionLines,
  roundMoney,
  roundQty,
  toBase,
  yieldNeedsNote,
  yieldVariancePct,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { loadInventoryFlags } from './inventory-flags';
import { postMovements, type MovementInput } from './stock-ledger';
import { StockAvailabilityService } from './stock-availability.service';
import { InventoryService, type InventoryActor } from './inventory.service';
import { effectiveYield, RECIPE_LINE_INCLUDE } from './recipe-book';
import type {
  PrepItemSummaryDto,
  PrepRecipeDto,
  ProduceBatchDto,
  ProductionBatchDto,
  SavePrepRecipeDto,
} from './dto/production.dto';
import type { InventoryItemDto } from './dto';

type Db = Prisma.TransactionClient;

const PREP_RECIPE = (restaurantId: string, inventoryItemId: string) => ({
  restaurantId,
  ownerType: 'prep_item',
  inventoryItemId,
});

/**
 * Prep items: their batch recipe ("Made from", D18) and production batches
 * (inventory-brief §5.8, §6.8, §9.3 E). A batch is one transaction: the
 * ingredient rows and the prep item are locked in id order first, then the
 * ingredients go out (`production_out`, valued at their average) and the
 * actual yield comes in (`production_in`) at what the ingredients cost ÷
 * what actually came out, so the weighted average of the prep item carries
 * the real cost. A yield outside the prep-yield tolerance needs a note.
 * Ingredients may go below zero (the shelf may be right and the count
 * wrong, D4); a count corrects it.
 */
@Injectable()
export class ProductionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private async prepItemOrFail(
    db: Pick<Db, 'inventoryItem'>,
    restaurantId: string,
    id: string,
  ) {
    const item = await db.inventoryItem.findFirst({
      where: { id, restaurantId },
      select: {
        id: true,
        name: true,
        kind: true,
        baseUnit: true,
        displayUnit: true,
        isActive: true,
        trackStock: true,
        units: { select: { name: true, factorBase: true } },
      },
    });
    if (!item || !item.isActive)
      throw new NotFoundException('Inventory item not found');
    if (item.kind !== 'prep') {
      throw new UnprocessableEntityException({
        code: 'PREP_RECIPE_MISSING',
        message: `${item.name} isn’t a prep item. Set its kind to Prep to give it a batch recipe.`,
        details: { kind: item.kind, item: item.name, reason: 'not_prep' },
      });
    }
    return item;
  }

  // ── Recipe ───────────────────────────────────────────────────────────

  async getRecipe(
    restaurantId: string,
    prepItemId: string,
    canSeeCost: boolean,
  ): Promise<PrepRecipeDto | null> {
    await this.prepItemOrFail(this.prisma, restaurantId, prepItemId);
    const r = await this.prisma.recipe.findFirst({
      where: PREP_RECIPE(restaurantId, prepItemId),
      include: RECIPE_LINE_INCLUDE,
    });
    if (!r || !r.yieldBase) return null;
    let batch = ZERO;
    const lines = r.lines.map((l) => {
      const y = effectiveYield(l);
      const cost = lineCost({
        inventoryItemId: l.inventoryItemId,
        qtyBase: l.qtyBase,
        yieldPct: y,
        avgCostBase: l.inventoryItem.avgCostBase,
      });
      batch = batch.add(cost);
      return {
        inventoryItemId: l.inventoryItemId,
        name: l.inventoryItem.name,
        kind: l.inventoryItem.kind,
        baseUnit: l.inventoryItem.baseUnit,
        displayUnit: l.inventoryItem.displayUnit,
        archived: !l.inventoryItem.isActive,
        trackStock: l.inventoryItem.trackStock,
        qty: dec(l.qty).toFixed(3),
        unit: l.unit,
        qtyBase: dec(l.qtyBase).toFixed(3),
        grossBase: roundQty(grossForYield(l.qtyBase, y)).toFixed(3),
        yieldPct: y.toFixed(2),
        yieldPctOverride: l.yieldPctOverride
          ? dec(l.yieldPctOverride).toFixed(2)
          : null,
        stockBase: dec(l.inventoryItem.stockBase).toFixed(3),
        ...(canSeeCost && { lineCost: roundMoney(cost).toFixed(2) }),
      };
    });
    const batchCost = roundMoney(batch);
    return {
      id: r.id,
      version: r.version,
      yieldBase: dec(r.yieldBase).toFixed(3),
      lines,
      ...(canSeeCost && {
        batchCost: batchCost.toFixed(2),
        plannedUnitCostBase: producedUnitCost(batchCost, r.yieldBase).toFixed(
          6,
        ),
      }),
    };
  }

  /**
   * Prep recipes may use other prep items, but not themselves or a cycle,
   * and no deeper than {@link MAX_RECIPE_DEPTH} (422 `RECIPE_CYCLE`).
   */
  private async assertNoCycle(
    tx: Db,
    restaurantId: string,
    prepItemId: string,
    ingredientIds: readonly string[],
  ) {
    let frontier = [...new Set(ingredientIds)];
    for (let depth = 1; frontier.length; depth++) {
      if (frontier.includes(prepItemId)) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_CYCLE',
          message:
            'A prep item can’t be made from itself, even through another prep item.',
        });
      }
      if (depth > MAX_RECIPE_DEPTH) {
        throw new UnprocessableEntityException({
          code: 'RECIPE_CYCLE',
          message: `Prep items can nest at most ${MAX_RECIPE_DEPTH} deep.`,
        });
      }
      const lines = await tx.recipeLine.findMany({
        where: {
          restaurantId,
          recipe: {
            restaurantId,
            ownerType: 'prep_item',
            inventoryItemId: { in: frontier },
          },
        },
        select: { inventoryItemId: true },
      });
      frontier = [...new Set(lines.map((l) => l.inventoryItemId))];
    }
  }

  async saveRecipe(
    restaurantId: string,
    prepItemId: string,
    dto: SavePrepRecipeDto,
    actor: InventoryActor,
  ): Promise<PrepRecipeDto | null> {
    if (dto.lines.length > MAX_RECIPE_LINES) {
      throw new UnprocessableEntityException({
        code: 'RECIPE_INGREDIENT_INVALID',
        message: `A recipe can have at most ${MAX_RECIPE_LINES} ingredients.`,
      });
    }
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const changes = await this.prisma.$transaction(async (tx) => {
      const item = await this.prepItemOrFail(tx, restaurantId, prepItemId);
      const existing = await tx.recipe.findFirst({
        where: PREP_RECIPE(restaurantId, prepItemId),
        include: { lines: true },
      });
      if (!dto.lines.length) {
        if (existing) {
          await tx.recipe.deleteMany({
            where: { id: existing.id, restaurantId },
          });
        }
      } else {
        const ids = dto.lines.map((l) => l.inventoryItemId);
        const dup = ids.findIndex((id, i) => ids.indexOf(id) !== i);
        if (dup >= 0) {
          throw new UnprocessableEntityException({
            code: 'RECIPE_INGREDIENT_INVALID',
            message:
              'The same ingredient is in this recipe twice. Combine the rows.',
            details: { lineIndex: dup, reason: 'duplicate' },
          });
        }
        await this.assertNoCycle(tx, restaurantId, prepItemId, ids);
        const found = await tx.inventoryItem.findMany({
          where: { id: { in: ids }, restaurantId, isActive: true },
          select: {
            id: true,
            baseUnit: true,
            units: { select: { name: true, factorBase: true } },
          },
        });
        const byId = new Map(found.map((f) => [f.id, f]));
        const lines = dto.lines.map((l, lineIndex) => {
          const ing = byId.get(l.inventoryItemId);
          if (!ing) {
            throw new UnprocessableEntityException({
              code: 'RECIPE_INGREDIENT_INVALID',
              message:
                'That ingredient no longer exists or is archived. Pick another.',
              details: { lineIndex, inventoryItemId: l.inventoryItemId },
            });
          }
          const qtyBase = toBase(
            l.qty,
            l.unit,
            ing.baseUnit as BaseUnit,
            ing.units,
            {
              lineIndex,
            },
          );
          if (qtyBase.lte(0)) {
            throw new UnprocessableEntityException({
              code: 'RECIPE_INGREDIENT_INVALID',
              message: 'Each ingredient needs a quantity above zero.',
              details: { lineIndex },
            });
          }
          return {
            restaurantId,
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
        const yieldBase = toBase(
          dto.yieldQty,
          dto.yieldUnit ?? item.displayUnit,
          item.baseUnit as BaseUnit,
          item.units,
          { field: 'yieldUnit' },
        );
        if (yieldBase.lte(0)) {
          throw new UnprocessableEntityException({
            code: 'PREP_RECIPE_MISSING',
            message: 'Enter how much one batch makes.',
            details: { field: 'yieldQty' },
          });
        }
        const same =
          existing &&
          dec(existing.yieldBase ?? 0).eq(yieldBase) &&
          existing.lines.length === lines.length &&
          lines.every((l) => {
            const e = existing.lines.find(
              (x) => x.inventoryItemId === l.inventoryItemId,
            );
            return (
              e &&
              dec(e.qtyBase).toFixed(3) === l.qtyBase &&
              e.unit === l.unit &&
              dec(e.qty).toFixed(3) === l.qty &&
              (e.yieldPctOverride
                ? dec(e.yieldPctOverride).toFixed(2)
                : null) === l.yieldPctOverride &&
              e.sortOrder === l.sortOrder
            );
          });
        if (!same) {
          const recipe = existing
            ? await tx.recipe.update({
                where: { id: existing.id, restaurantId },
                data: {
                  yieldBase: yieldBase.toFixed(3),
                  version: { increment: 1 },
                  needsReview: false,
                  updatedBy: actor.userId,
                },
              })
            : await tx.recipe.create({
                data: {
                  ...PREP_RECIPE(restaurantId, prepItemId),
                  menuItemId: null,
                  optionId: null,
                  mode: 'base',
                  yieldBase: yieldBase.toFixed(3),
                  updatedBy: actor.userId,
                },
              });
          await tx.recipeLine.deleteMany({
            where: { recipeId: recipe.id, restaurantId },
          });
          await tx.recipeLine.createMany({
            data: lines.map((l) => ({ ...l, recipeId: recipe.id })),
          });
        }
      }
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'inventory.prep_recipe_saved',
          resource: 'recipe',
          resourceId: existing?.id ?? null,
          details: {
            prepItemId,
            name: item.name,
            lines: dto.lines.length,
            removed: !dto.lines.length,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      // A prep recipe doesn't gate dishes itself, but its ingredients' "used
      // in" changed: nothing to restate. Kept for symmetry with item saves.
      return [];
    });
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, restaurantId, changes);
    return this.getRecipe(
      restaurantId,
      prepItemId,
      canSeeStockCost(actor.role),
    );
  }

  // ── Production ───────────────────────────────────────────────────────

  private static batchView(
    b: Prisma.ProductionBatchGetPayload<{
      include: {
        prepItem: { select: { name: true; baseUnit: true; displayUnit: true } };
      };
    }>,
    canSeeCost: boolean,
    tolerancePct: number,
  ): ProductionBatchDto {
    return {
      id: b.id,
      prepItemId: b.prepItemId,
      prepItemName: b.prepItem.name,
      baseUnit: b.prepItem.baseUnit,
      displayUnit: b.prepItem.displayUnit,
      recipeVersion: b.recipeVersion,
      batches: dec(b.batches).toFixed(3),
      plannedYieldBase: dec(b.plannedYieldBase).toFixed(3),
      actualYieldBase: dec(b.actualYieldBase).toFixed(3),
      yieldVariancePct: dec(b.yieldVariancePct).toFixed(2),
      outsideTolerance: yieldNeedsNote(
        b.plannedYieldBase,
        b.actualYieldBase,
        tolerancePct,
      ),
      note: b.note,
      producedBy: b.producedBy,
      producedAt: b.producedAt.toISOString(),
      ...(canSeeCost && {
        ingredientsValue: dec(b.ingredientsValue).toFixed(2),
        unitCostBase: dec(b.unitCostBase).toFixed(6),
      }),
    };
  }

  async listBatches(
    restaurantId: string,
    opts: { prepItemId?: string; limit: number; offset: number },
    canSeeCost: boolean,
  ) {
    const where: Prisma.ProductionBatchWhereInput = {
      restaurantId,
      ...(opts.prepItemId && { prepItemId: opts.prepItemId }),
    };
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.productionBatch.findMany({
        where,
        include: {
          prepItem: {
            select: { name: true, baseUnit: true, displayUnit: true },
          },
        },
        orderBy: { producedAt: 'desc' },
        take: opts.limit,
        skip: opts.offset,
      }),
      this.prisma.productionBatch.count({ where }),
    ]);
    return {
      batches: rows.map((b) =>
        ProductionService.batchView(
          b,
          canSeeCost,
          flags.settings.prepYieldTolerancePct,
        ),
      ),
      total,
    };
  }

  /** Prep items with their recipe summary and when they were last made. */
  async listPrepItems(
    restaurantId: string,
    canSeeCost: boolean,
  ): Promise<PrepItemSummaryDto[]> {
    const { items } = await this.inventory.findAll(
      restaurantId,
      { kind: 'prep', isActive: true, limit: 500, offset: 0 },
      canSeeCost,
    );
    if (!items.length) return [];
    const ids = items.map((i) => i.id);
    const [recipes, last] = await Promise.all([
      this.prisma.recipe.findMany({
        where: {
          restaurantId,
          ownerType: 'prep_item',
          inventoryItemId: { in: ids },
        },
        select: {
          inventoryItemId: true,
          yieldBase: true,
          _count: { select: { lines: true } },
        },
      }),
      this.prisma.productionBatch.groupBy({
        by: ['prepItemId'],
        where: { restaurantId, prepItemId: { in: ids } },
        _max: { producedAt: true },
      }),
    ]);
    const recipeOf = new Map(recipes.map((r) => [r.inventoryItemId, r]));
    const lastOf = new Map(last.map((l) => [l.prepItemId, l._max.producedAt]));
    return items.map((item) => {
      const r = recipeOf.get(item.id);
      return {
        item,
        yieldBase: r?.yieldBase ? dec(r.yieldBase).toFixed(3) : null,
        ingredientCount: r?._count.lines ?? 0,
        lastProducedAt: lastOf.get(item.id)?.toISOString() ?? null,
      };
    });
  }

  async produce(
    restaurantId: string,
    prepItemId: string,
    dto: ProduceBatchDto,
    actor: InventoryActor,
  ): Promise<{
    batch: ProductionBatchDto;
    item: InventoryItemDto;
    idempotentReplay?: boolean;
  }> {
    const canSeeCost = canSeeStockCost(actor.role);
    const requestHash = requestFingerprint({ prepItemId, ...dto });
    if (dto.idempotencyKey) {
      const prior = await this.replay(
        restaurantId,
        dto.idempotencyKey,
        requestHash,
        canSeeCost,
      );
      if (prior) return prior;
    }
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    let outcome: {
      batchId: string;
      changes: Awaited<ReturnType<StockAvailabilityService['recompute']>>;
    };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const item = await this.prepItemOrFail(tx, restaurantId, prepItemId);
        if (!item.trackStock) {
          throw new UnprocessableEntityException({
            code: 'STOCK_UNTRACKED',
            message: `${item.name} doesn't track stock. Turn on stock tracking first.`,
            details: { item: item.name },
          });
        }
        const recipe = await tx.recipe.findFirst({
          where: PREP_RECIPE(restaurantId, prepItemId),
          include: RECIPE_LINE_INCLUDE,
        });
        if (!recipe || !recipe.yieldBase || !recipe.lines.length) {
          throw new UnprocessableEntityException({
            code: 'PREP_RECIPE_MISSING',
            message: `${item.name} has no recipe yet. Add what one batch is made from first.`,
            details: { item: item.name, reason: 'no_recipe' },
          });
        }
        // Lock every row this batch writes, in id order (V-03), so the
        // averages read below are the ones the movements will use.
        const lockIds = [
          ...new Set([
            prepItemId,
            ...recipe.lines.map((l) => l.inventoryItemId),
          ]),
        ].sort();
        await tx.$queryRaw`SELECT "id" FROM "inventory_items" WHERE "restaurant_id" = ${restaurantId} AND "id" IN (${Prisma.join(lockIds)}) ORDER BY "id" FOR UPDATE`;
        const fresh = await tx.inventoryItem.findMany({
          where: { restaurantId, id: { in: lockIds } },
          select: { id: true, avgCostBase: true, trackStock: true },
        });
        const now = new Map(fresh.map((f) => [f.id, f]));

        const planned = plannedYield(recipe.yieldBase, dto.batches);
        const actual =
          dto.actualYield != null
            ? toBase(
                dto.actualYield,
                dto.actualYieldUnit ?? item.displayUnit,
                item.baseUnit as BaseUnit,
                item.units,
                { field: 'actualYieldUnit' },
              )
            : planned;
        if (actual.lte(0)) {
          throw new UnprocessableEntityException({
            code: 'PRODUCTION_NOTE_REQUIRED',
            message: 'Enter how much came out.',
            details: { field: 'actualYield' },
          });
        }
        const tol = flags.settings.prepYieldTolerancePct;
        if (yieldNeedsNote(planned, actual, tol) && !dto.note?.trim()) {
          throw new UnprocessableEntityException({
            code: 'PRODUCTION_NOTE_REQUIRED',
            message: `The yield is ${yieldVariancePct(planned, actual).toFixed(1)} % off the recipe, more than ±${tol} %. Add a note saying why.`,
            details: {
              field: 'note',
              variancePct: yieldVariancePct(planned, actual).toFixed(2),
              tolerancePct: tol,
            },
          });
        }

        const batchId = randomUUID();
        const outs = productionLines(
          recipe.lines.map((l) => ({
            inventoryItemId: l.inventoryItemId,
            qtyBase: l.qtyBase,
            yieldPct: effectiveYield(l),
          })),
          dto.batches,
        );
        // Value every ingredient at its average now (rows are locked, so
        // the ledger values each out row at exactly this); an untracked
        // ingredient (water, salt) is costed but never moved.
        let ingredientsValue: Decimal = ZERO;
        const movements: MovementInput[] = [];
        for (const o of outs) {
          const row = now.get(o.inventoryItemId);
          const avg = dec(row?.avgCostBase ?? 0);
          ingredientsValue = ingredientsValue.add(
            movementValue(o.grossBase, avg),
          );
          if (!row?.trackStock || o.grossBase.isZero()) continue;
          movements.push({
            inventoryItemId: o.inventoryItemId,
            kind: 'production_out',
            qtyBase: o.grossBase.neg(),
            sourceType: 'production',
            sourceId: batchId,
            recipeId: recipe.id,
            recipeVersion: recipe.version,
            reason: `Used for ${item.name}`,
            performedById: actor.userId,
            performedBy: actor.name,
          });
        }
        ingredientsValue = roundMoney(ingredientsValue);
        const unitCostBase = producedUnitCost(ingredientsValue, actual);
        movements.push({
          inventoryItemId: prepItemId,
          kind: 'production_in',
          qtyBase: actual,
          unitCostBase,
          sourceType: 'production',
          sourceId: batchId,
          recipeId: recipe.id,
          recipeVersion: recipe.version,
          reason: dto.note?.trim() || `Batch ×${dec(dto.batches).toFixed()}`,
          withinTolerance: !yieldNeedsNote(planned, actual, tol),
          performedById: actor.userId,
          performedBy: actor.name,
        });
        await postMovements(tx, restaurantId, movements);
        await tx.productionBatch.create({
          data: {
            id: batchId,
            restaurantId,
            prepItemId,
            recipeId: recipe.id,
            recipeVersion: recipe.version,
            batches: dec(dto.batches).toFixed(3),
            plannedYieldBase: planned.toFixed(3),
            actualYieldBase: actual.toFixed(3),
            yieldVariancePct: yieldVariancePct(planned, actual).toFixed(2),
            ingredientsValue: ingredientsValue.toFixed(2),
            unitCostBase: unitCostBase.toFixed(6),
            note: dto.note?.trim() || null,
            producedById: actor.userId,
            producedBy: actor.name,
            idempotencyKey: dto.idempotencyKey ?? null,
            requestHash: dto.idempotencyKey ? requestHash : null,
          },
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: actor.userId,
            action: 'inventory.prep_produced',
            resource: 'production_batch',
            resourceId: batchId,
            details: {
              prepItemId,
              name: item.name,
              batches: dec(dto.batches).toFixed(3),
              plannedYieldBase: planned.toFixed(3),
              actualYieldBase: actual.toFixed(3),
              ingredientsValue: ingredientsValue.toFixed(2),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        const changes = await this.availability.recompute(
          tx,
          restaurantId,
          { inventoryItemIds: lockIds },
          flags.settings.lowPortionThreshold,
        );
        return { batchId, changes };
      });
    } catch (err) {
      if (dto.idempotencyKey && isUniqueViolation(err)) {
        const prior = await this.replay(
          restaurantId,
          dto.idempotencyKey,
          requestHash,
          canSeeCost,
        );
        if (prior) return prior;
      }
      throw err;
    }
    if (flags.enabled)
      emitCatalogStockState(this.eventEmitter, restaurantId, outcome.changes);
    return {
      batch: await this.batchById(restaurantId, outcome.batchId, canSeeCost),
      item: await this.inventory.getItem(restaurantId, prepItemId, canSeeCost),
    };
  }

  private async batchById(
    restaurantId: string,
    id: string,
    canSeeCost: boolean,
  ) {
    const b = await this.prisma.productionBatch.findFirst({
      where: { id, restaurantId },
      include: {
        prepItem: { select: { name: true, baseUnit: true, displayUnit: true } },
      },
    });
    if (!b) throw new NotFoundException('Batch not found');
    const flags = await loadInventoryFlags(this.prisma, restaurantId);
    return ProductionService.batchView(
      b,
      canSeeCost,
      flags.settings.prepYieldTolerancePct,
    );
  }

  private async replay(
    restaurantId: string,
    key: string,
    requestHash: string,
    canSeeCost: boolean,
  ) {
    const prior = await this.prisma.productionBatch.findFirst({
      where: { restaurantId, idempotencyKey: key },
      select: { id: true, prepItemId: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash && prior.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'This key was already used for another batch. Start a new one.',
      });
    }
    return {
      batch: await this.batchById(restaurantId, prior.id, canSeeCost),
      item: await this.inventory.getItem(
        restaurantId,
        prior.prepItemId,
        canSeeCost,
      ),
      idempotentReplay: true as const,
    };
  }
}
