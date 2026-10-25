import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { catalogScopesForSections, variantLabel } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { ZERO } from 'src/lib/inventory';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  CatalogReader,
  CatalogRepository,
  catalogWriteError,
} from 'src/modules/catalog';
import {
  InventoryService,
  StockAvailabilityService,
  loadInventoryFlags,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import type { GenerateVariantsDto, VariantStockDto } from './dto';
import type { MenuItem } from './interfaces';
import { skuToken, withGeneratedVariants } from './menu-variant-generate';

type AuditContext = { ipAddress?: string; userAgent?: string };

type StockStateChanges = Awaited<
  ReturnType<StockAvailabilityService['recompute']>
>;

const GENERATE_TX = { timeout: 30_000, maxWait: 10_000 } as const;

export interface GenerateVariantsResult {
  item: MenuItem;
  addedIds: string[];
  stockLinked: number;
}

/**
 * RX-13: the variant matrix generator and the per-variant stock link
 * (retail-erp-plan §6 Lane C, retail-plan §2.1 "Stock link"). One
 * transaction:
 *
 * 1. the catalog write (`CatalogRepository.writeInExistingTx`: head lock,
 *    row versions, `catalog_codes`, revision bump, change feed and the price
 *    book of the new revision), whose mutation is `withGeneratedVariants`;
 * 2. with `stockLink`, for every variant of the item without a stock link:
 *    an `InventoryItem{kind:'retail', sku: variant SKU, pc}` (an active
 *    piece-counted item already carrying that SKU is reused, never
 *    duplicated) and a `replace` option recipe of 1 pc keyed by the variant
 *    id (CAT-9: how the till and the PO resolve a variant's stock);
 * 3. the audit row, and the auto-86 state of the item recomputed.
 *
 * `catalog:changed` and the stock-state event go out after commit. A
 * removed variant keeps its stock item (stock history), as an option does.
 */
@Injectable()
export class MenuVariantGenerateService {
  private readonly logger = new Logger(MenuVariantGenerateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogRepository,
    private readonly reader: CatalogReader,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async generate(
    businessId: string,
    itemId: string,
    dto: GenerateVariantsDto,
    userId: string,
    context?: AuditContext,
  ): Promise<GenerateVariantsResult> {
    const flags = await loadInventoryFlags(this.prisma, businessId);
    if (dto.stockLink && !flags.enabled) {
      throw new ConflictException({
        code: 'VARIANT_GEN_INVENTORY_OFF',
        message:
          'Stock tracking is off for this business, so variants can’t get their own stock. Turn on Inventory, or generate without stock.',
      });
    }
    let out: {
      revision: number;
      written: boolean;
      item: MenuItem;
      addedIds: string[];
      stockLinked: number;
      stockChanges: StockStateChanges;
    };
    try {
      out = await this.prisma.$transaction(async (tx) => {
        let category = '';
        // Internal codes a removed variant's stock item still carries.
        const [used] = await tx.$queryRaw<{ seq: bigint | null }[]>`
          SELECT max(substring(barcode from 3 for 10)::bigint) AS seq
            FROM inventory_items
           WHERE business_id = ${businessId}
             AND barcode ~ '^20[0-9]{11}$'`;
        const usedSequence = Number(used?.seq ?? 0);
        const write = await this.catalog.writeInExistingTx(
          tx,
          businessId,
          (draft) => {
            const index = draft.items.findIndex((i) => i.id === itemId);
            if (index === -1) {
              throw new NotFoundException(
                `Menu item with ID ${itemId} not found`,
              );
            }
            const current = draft.items[index];
            category =
              draft.categories.find((c) => c.id === current.categoryId)?.name ??
              '';
            const gen = withGeneratedVariants(
              current,
              dto,
              () => uuidv4(),
              draft.items,
              { usedSequence },
            );
            draft.items[index] = {
              ...gen.item,
              updatedAt: new Date().toISOString(),
            };
            return gen.addedIds;
          },
          {
            expect: [
              { kind: 'item', id: itemId, version: dto.expectedVersion },
            ],
          },
        );
        const item = write.menu.items.find((i) => i.id === itemId);
        if (!item) {
          throw new NotFoundException(`Menu item with ID ${itemId} not found`);
        }
        const addedIds = write.written ? (write.result ?? []) : [];
        let stockLinked = 0;
        let stockChanges: StockStateChanges = [];
        if (dto.stockLink) {
          stockLinked = await this.linkStockInTx(
            tx,
            businessId,
            item,
            category,
            userId,
          );
          if (stockLinked > 0) {
            stockChanges = await this.availability.recompute(
              tx,
              businessId,
              { menuItemIds: [itemId] },
              flags.settings.lowPortionThreshold,
            );
          }
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'UPDATE',
            resource: 'menu_item',
            resourceId: itemId,
            details: {
              itemId,
              action: 'variants.generate',
              axes: dto.axes.map((a) => a.key),
              added: addedIds.length,
              variants: item.variants?.length ?? 0,
              barcode: dto.barcode,
              stockLinked,
            } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        return {
          revision: write.revision,
          written: write.written,
          item,
          addedIds,
          stockLinked,
          stockChanges,
        };
      }, GENERATE_TX);
    } catch (e) {
      throw catalogWriteError(e);
    }
    if (out.written) {
      emitCatalogChanged(
        this.eventEmitter,
        businessId,
        out.revision,
        catalogScopesForSections(['items']),
      );
    }
    if (flags.enabled && out.stockChanges.length) {
      emitCatalogStockState(this.eventEmitter, businessId, out.stockChanges);
    }
    this.logger.log(
      `Variants generated for item ${itemId} of ${businessId}: +${out.addedIds.length}, ${out.stockLinked} stock-linked`,
    );
    return {
      item: out.item,
      addedIds: out.addedIds,
      stockLinked: out.stockLinked,
    };
  }

  /**
   * Give every variant of `item` without a stock link its own stock item and
   * a 1 pc `replace` recipe. Set-based: one read of the links, one of the
   * SKUs, then `createMany` for items, recipes and lines (a 200-variant
   * style is a handful of statements, not 600). Returns how many it linked.
   */
  async linkStockInTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    item: MenuItem,
    category: string,
    userId: string,
  ): Promise<number> {
    const variants = item.variants ?? [];
    if (!variants.length) return 0;
    const linked = await tx.recipe.findMany({
      where: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: item.id,
        optionId: { in: variants.map((v) => v.id) },
      },
      select: { optionId: true },
    });
    const has = new Set(linked.map((r) => r.optionId));
    const todo = variants.filter((v) => !has.has(v.id));
    if (!todo.length) return 0;

    const prefix = skuToken(item.styleCode ?? '') || 'VAR';
    const skuOf = (v: (typeof todo)[number]) =>
      v.sku ?? `${prefix}-${v.id.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
    const skus = todo.map(skuOf);
    const found = await tx.inventoryItem.findMany({
      where: { businessId, sku: { in: skus } },
      select: {
        id: true,
        sku: true,
        isActive: true,
        baseUnit: true,
        kind: true,
      },
    });
    const bySku = new Map(found.map((f) => [f.sku, f]));
    // Only an active, piece-counted retail item can be a variant's stock.
    const unusable = found.filter(
      (f) => !f.isActive || f.baseUnit !== 'pc' || f.kind !== 'retail',
    );
    if (unusable.length) {
      throw new ConflictException({
        code: 'VARIANT_GEN_STOCK_SKU_TAKEN',
        message: `A stock item that is archived, not counted in pieces or not a retail item already has the SKU ${unusable
          .slice(0, 3)
          .map((u) => u.sku)
          .join(', ')}. Rename it in Inventory, or change the variant’s SKU.`,
        details: { skus: unusable.slice(0, 20).map((u) => u.sku) },
      });
    }

    const legacy = InventoryService.legacyColumns({
      stockBase: ZERO,
      parBase: ZERO,
      avgCostBase: ZERO,
      displayUnit: 'piece',
      isActive: true,
    });
    const axes = item.variantAxes ?? [];
    const created: Prisma.InventoryItemCreateManyInput[] = [];
    const links = todo.map((v, i) => {
      const sku = skus[i];
      let inventoryItemId = bySku.get(sku)?.id;
      if (!inventoryItemId) {
        inventoryItemId = uuidv4();
        created.push({
          id: inventoryItemId,
          businessId,
          name: `${item.name} · ${variantLabel({ variantAxes: axes }, v)}`.slice(
            0,
            200,
          ),
          sku,
          barcode: v.barcode ?? null,
          barcodeFormat: v.barcode ? (v.barcodeFormat ?? null) : null,
          category: category || 'Retail',
          kind: 'retail',
          baseUnit: 'pc',
          displayUnit: 'piece',
          stockBase: '0',
          parBase: '0',
          avgCostBase: '0',
          trackStock: true,
          gatesAvailability: true,
          restockOnReturn: true,
          isActive: true,
          ...legacy,
          transactions: [],
          linkedMenuItems: [],
          alerts: [],
        });
        bySku.set(sku, {
          id: inventoryItemId,
          sku,
          isActive: true,
          baseUnit: 'pc',
          kind: 'retail',
        });
      }
      return { variantId: v.id, recipeId: uuidv4(), inventoryItemId };
    });
    if (created.length) {
      await tx.inventoryItem.createMany({ data: created });
    }
    await tx.recipe.createMany({
      data: links.map((l) => ({
        id: l.recipeId,
        businessId,
        ownerType: 'catalog_option',
        menuItemId: item.id,
        optionId: l.variantId,
        mode: 'replace',
        updatedBy: userId,
      })),
    });
    await tx.recipeLine.createMany({
      data: links.map((l) => ({
        businessId,
        recipeId: l.recipeId,
        inventoryItemId: l.inventoryItemId,
        qty: '1.000',
        unit: 'pc',
        qtyBase: '1.000',
        sortOrder: 0,
      })),
    });
    return links.length;
  }

  /**
   * The on-hand of each stock-linked variant of an item (the matrix grid,
   * read-only): its single-line option recipe's stock item. 404 when the
   * item isn't in the business's menu.
   */
  async variantStock(
    businessId: string,
    itemId: string,
  ): Promise<VariantStockDto[]> {
    const menu = await this.reader.items(businessId, [itemId]);
    const item = menu.items.find((i) => i.id === itemId);
    if (!item) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }
    const ids = (item.variants ?? []).map((v) => v.id);
    if (!ids.length) return [];
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: itemId,
        optionId: { in: ids },
      },
      select: {
        optionId: true,
        lines: {
          where: { businessId },
          select: {
            inventoryItem: {
              select: { id: true, stockBase: true, displayUnit: true },
            },
          },
        },
      },
    });
    return recipes.flatMap((r): VariantStockDto[] =>
      r.optionId && r.lines.length === 1
        ? [
            {
              variantId: r.optionId,
              inventoryItemId: r.lines[0].inventoryItem.id,
              onHand: r.lines[0].inventoryItem.stockBase.toFixed(3),
              unit: r.lines[0].inventoryItem.displayUnit,
            },
          ]
        : [],
    );
  }
}
