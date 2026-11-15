import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { catalogScopesForSections } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
  catalogWriteError,
  isBrandOwner,
  withCatalogScope,
  type BrandWriteOwner,
  oneItemScopeUnlessStyle,
} from 'src/modules/catalog';
import { TenantContext } from 'src/lib/tenant';
import {
  StockAvailabilityService,
  linkVariantStockInTx,
  loadInventoryFlags,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import type { GenerateVariantsDto, VariantStockDto } from './dto';
import type { MenuItem } from './interfaces';
import {
  lastInternalSequence,
  withGeneratedVariants,
} from './menu-variant-generate';
import { auditBrandMembers } from './menu-brand-audit';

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
    // RX-39: brand (HQ) generation. Optional only so hand-built specs can
    // omit it.
    @Optional() private readonly brand?: BrandCatalogRepository,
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
        // Internal codes a removed variant's stock item still carries, and
        // (RX-39) the brand catalog's: its codes share this outlet's code
        // space, so the outlet continues after them instead of clashing.
        const [used] = await tx.$queryRaw<
          { seq: bigint | null; own: string[] | null }[]
        >(
          withCatalogScope(
            businessId,
            Prisma.sql`SELECT GREATEST(
               (SELECT max(substring(barcode from 3 for 10)::bigint)
                  FROM inventory_items
                 WHERE business_id = ${businessId}
                   AND barcode ~ '^20[0-9]{11}$'),
               (SELECT max(substring(k.code from 3 for 10)::bigint)
                  FROM catalog_codes k
                  JOIN catalog_scope s ON s.id = k.catalog_id
                  JOIN catalogs c ON c.id = k.catalog_id AND c.franchise_id IS NOT NULL
                 WHERE k.kind = 'barcode' AND k.code ~ '^20[0-9]{11}$')
             ) AS seq,
             -- Catalog-write scale: the highest internal-looking codes of
             -- the own catalog (the write below only reads this item), so
             -- the sequence continues after every own item and variant as
             -- when the generator read the whole catalog.
             -- (Key range scans backwards on the own code space: a code of
             -- this shape sorts by its sequence.)
             ARRAY(SELECT x.code FROM (
               (SELECT k.code FROM catalog_codes k
                  JOIN catalog_scope s ON s.id = k.catalog_id
                 WHERE k.scope_key = ${`b:${businessId}`} AND k.kind = 'barcode'
                   AND k.code >= '20' AND k.code < '21' AND k.code ~ '^20[0-9]{11}$'
                 ORDER BY k.code DESC LIMIT 100)
               UNION ALL
               (SELECT k.code FROM catalog_codes k
                  JOIN catalog_scope s ON s.id = k.catalog_id
                 WHERE k.scope_key = ${`b:${businessId}`} AND k.kind = 'sku'
                   AND k.code >= '20' AND k.code < '21' AND k.code ~ '^20[0-9]{11}$'
                 ORDER BY k.code DESC LIMIT 100)) x) AS own`,
          ),
        );
        const usedSequence = Math.max(
          Number(used?.seq ?? 0),
          lastInternalSequence(used?.own ?? []),
        );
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
            // Planned from this item's rows (a code another item holds, or
            // a combo, falls back to the whole catalog). CQ-29: a new style
            // code is checked against every item, so it plans from them all.
            scope: oneItemScopeUnlessStyle(itemId, dto),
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
   * RX-39: the generator on a **brand** item (franchise HQ; the caller has
   * checked HQ write access). One brand write (`BrandCatalogRepository.
   * writeBrand`: the brand row locked, row versions, `f:` codes, the policy
   * re-applied, every member outlet bumped with its price book). No stock
   * here: a brand variant gets its stock item at each outlet on the first
   * stock touch there (`ensureBrandVariantStockInTx`), so `stockLink` is
   * refused.
   *
   * Codes: a brand code may not be one a member outlet's own item or variant
   * carries (the member check under the outlet locks refuses the write; it
   * is mapped to `VARIANT_GEN_CODE_CLASH`), and internal EAN-13s continue
   * after the highest one any member outlet uses (catalog codes or stock
   * items), so the brand never hands out an outlet's code.
   */
  async generateBrand(
    owner: BrandWriteOwner,
    itemId: string,
    dto: GenerateVariantsDto,
    userId: string,
    context?: AuditContext,
  ): Promise<GenerateVariantsResult & { members: number }> {
    if (!this.brand) throw new Error('brand variant writes are not wired');
    // Only the HQ service builds a brand owner (after its access and
    // coverage checks); a plain id never reaches the brand write.
    if (!isBrandOwner(owner)) throw new Error('not a brand write owner');
    const franchiseId = owner.franchiseId;
    if (dto.stockLink) {
      throw new BadRequestException(
        'Brand variants get their own stock item at each outlet automatically. Generate without stockLink.',
      );
    }
    const usedSequence =
      dto.barcode === 'internal'
        ? await this.memberInternalSequence(franchiseId)
        : 0;
    let out: Awaited<ReturnType<BrandCatalogRepository['writeBrand']>>;
    try {
      out = await this.brand.writeBrand<string[]>(
        franchiseId,
        (draft) => {
          const index = draft.items.findIndex((i) => i.id === itemId);
          if (index === -1) {
            throw new NotFoundException(
              `Menu item with ID ${itemId} not found`,
            );
          }
          const gen = withGeneratedVariants(
            draft.items[index],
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
          expect: [{ kind: 'item', id: itemId, version: dto.expectedVersion }],
        },
      );
    } catch (e) {
      throw brandCodeClash(e);
    }
    const item = out.menu.items.find((i) => i.id === itemId);
    if (!item) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }
    if (out.written) {
      const scopes = catalogScopesForSections(['items']);
      for (const m of out.members) {
        emitCatalogChanged(this.eventEmitter, m.businessId, m.revision, scopes);
      }
    }
    const addedIds = out.written ? ((out.result as string[]) ?? []) : [];
    if (out.written) {
      await auditBrandMembers(
        this.prisma,
        franchiseId,
        userId,
        'UPDATE',
        'menu_item',
        itemId,
        {
          itemId,
          action: 'variants.generate',
          axes: dto.axes.map((a) => a.key),
          added: addedIds.length,
          variants: item.variants?.length ?? 0,
          barcode: dto.barcode,
        },
        context,
      );
    }
    this.logger.log(
      `Brand variants generated for item ${itemId} of franchise ${franchiseId}: +${addedIds.length}, ${out.members.length} outlets bumped`,
    );
    return { item, addedIds, stockLinked: 0, members: out.members.length };
  }

  /**
   * The highest internal (`20…`) sequence any member outlet of the
   * franchise uses, in its own catalog codes or its stock items. Read by
   * franchise id only, after the HQ route checked access; one number
   * leaves, nothing else.
   */
  private async memberInternalSequence(franchiseId: string): Promise<number> {
    const [row] = await TenantContext.runCrossTenant(
      () =>
        this.prisma.$queryRaw<{ seq: bigint | null }[]>`
        SELECT GREATEST(
          (SELECT max(substring(k.code from 3 for 10)::bigint)
             FROM catalog_codes k
             JOIN catalogs c ON c.id = k.catalog_id
             JOIN businesses b ON b.id = c.business_id
            WHERE b.franchise_id = ${franchiseId}
              AND k.kind = 'barcode' AND k.code ~ '^20[0-9]{11}$'),
          (SELECT max(substring(ii.barcode from 3 for 10)::bigint)
             FROM inventory_items ii
             JOIN businesses b ON b.id = ii.business_id
            WHERE b.franchise_id = ${franchiseId}
              AND ii.barcode ~ '^20[0-9]{11}$')
        ) AS seq`,
    );
    return Number(row?.seq ?? 0);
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
    const out = await linkVariantStockInTx(
      tx,
      businessId,
      [{ item, variants: item.variants ?? [], category }],
      userId,
      { unusable: 'throw' },
    );
    return out.linked;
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

/**
 * RX-39: a brand write refused because a member outlet's own item or
 * variant already carries one of its codes is, for the generator, a
 * `VARIANT_GEN_CODE_CLASH` (nothing was written).
 */
export function brandCodeClash(e: unknown): unknown {
  if (!(e instanceof ConflictException)) return e;
  const body = e.getResponse() as {
    code?: string;
    details?: { codes?: string[] };
  };
  const codes = body?.details?.codes;
  if (body?.code !== 'CATALOG_ID_COLLISION' || !codes?.length) return e;
  const one = codes.length === 1;
  return new ConflictException({
    code: 'VARIANT_GEN_CODE_CLASH',
    message: `${one ? 'A code' : `${codes.length} codes`} the generator makes ${one ? 'is' : 'are'} already used by an item of one of your outlets: ${codes.slice(0, 5).join(', ')}. Change the pattern or the style code.`,
    details: { codes: codes.slice(0, 20) },
  });
}
