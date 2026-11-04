import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import {
  BUSINESS_TYPE_VERTICALS,
  catalogScopesForSections,
  requiresKitchenByDefault,
  type BusinessType,
} from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  CatalogReader,
  CatalogRepository,
  NO_CATALOG_CHANGE,
  catalogWriteError,
} from 'src/modules/catalog';
import {
  StockAvailabilityService,
  linkVariantStockInTx,
  loadInventoryFlags,
} from 'src/modules/inventory';
import type { MenuData, MenuItem } from 'src/modules/menu';
import { PrismaService } from 'src/modules/prisma';
import {
  applyItemRows,
  checkItemRows,
  type ApplyItemsResult,
} from './import-items';
import { ImportImagesService } from './import-images.service';
import type { ImportRecord } from './import-records';
import type {
  EntityImporter,
  ImportContext,
  ImportNotice,
  ImportResult,
} from './importer';

/** A batch writes up to 500 rows of catalog plus their stock links. */
const ITEMS_TX = { timeout: 60_000, maxWait: 10_000 } as const;

interface BusinessFacts {
  requiresKitchen: boolean;
  retail: boolean;
}

/**
 * RX-16 items: one catalog write per batch through `CatalogRepository`
 * (head-row lock, row versions, `catalog_codes` uniqueness, the revision
 * bump, change feed and price book), then, at a retail outlet with stock
 * on, every new variant's own stock item + 1 pc recipe
 * (`linkVariantStockInTx`, as the RX-13 generator does), all in one
 * transaction; `catalog:changed` after commit.
 */
@Injectable()
export class ItemsImporter implements EntityImporter {
  readonly entity = 'items' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogRepository,
    private readonly reader: CatalogReader,
    private readonly availability: StockAvailabilityService,
    private readonly events: EventEmitter2,
    private readonly images: ImportImagesService,
  ) {}

  /** How many of the photos asked for aren't stored yet. */
  private async newImages(
    businessId: string,
    result: ApplyItemsResult,
  ): Promise<number> {
    if (!result.images.length) return 0;
    const done = await this.prisma.importImageTask.findMany({
      where: {
        businessId,
        status: 'done',
        itemId: { in: result.images.map((i) => i.itemId) },
      },
      select: { itemId: true, urls: true },
    });
    const key = (itemId: string, urls: readonly string[]) =>
      `${itemId} ${urls.join(' ')}`;
    const have = new Set(done.map((d) => key(d.itemId, d.urls)));
    return result.images.filter((i) => !have.has(key(i.itemId, i.urls))).length;
  }

  prepare(records: ImportRecord[]): void {
    checkItemRows(records);
  }

  private async facts(businessId: string): Promise<BusinessFacts> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    return {
      requiresKitchen: requiresKitchenByDefault(b?.type),
      retail:
        BUSINESS_TYPE_VERTICALS[(b?.type ?? '') as BusinessType] === 'retail',
    };
  }

  private notices(
    result: ApplyItemsResult,
    menu: MenuData,
    retail: boolean,
  ): ImportNotice[] {
    if (!retail) return [];
    const plain = result.touchedItemIds.some((id) => {
      const i = menu.items.find((m) => m.id === id);
      return i && !i.variants?.length;
    });
    return plain ? [{ code: 'plain_items_no_stock' }] : [];
  }

  async dryRun(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const [facts, current] = await Promise.all([
      this.facts(ctx.businessId),
      this.reader.menu(ctx.businessId),
    ]);
    // The reader's menu is frozen: plan on a copy.
    const menu = structuredClone({
      categories: current.categories,
      items: current.items,
      modifierGroups: current.modifierGroups,
    }) as MenuData;
    const result = applyItemRows(menu, records, {
      newId: uuidv4,
      now: new Date().toISOString(),
      requiresKitchen: facts.requiresKitchen,
    });
    return {
      outcomes: result.outcomes,
      totals: {
        categoriesCreated: result.categoriesCreated,
        images: await this.newImages(ctx.businessId, result),
      },
      notices: this.notices(result, menu, facts.retail),
    };
  }

  async apply(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const { businessId } = ctx;
    const facts = await this.facts(businessId);
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const link = facts.retail && flags.enabled;
    let out: {
      result: ApplyItemsResult;
      menu: MenuData;
      revision: number;
      written: boolean;
      stockChanges: Awaited<ReturnType<StockAvailabilityService['recompute']>>;
    };
    try {
      out = await this.prisma.$transaction(async (tx) => {
        let result: ApplyItemsResult | null = null;
        const write = await this.catalog.writeInExistingTx(
          tx,
          businessId,
          (draft) => {
            result = applyItemRows(draft, records, {
              newId: uuidv4,
              now: new Date().toISOString(),
              requiresKitchen: facts.requiresKitchen,
            });
            return result.touchedItemIds.length ? result : NO_CATALOG_CHANGE;
          },
        );
        const applied: ApplyItemsResult | null = result;
        if (!applied) throw new Error('catalog mutation did not run');
        const touched = write.menu.items.filter((i) =>
          applied.touchedItemIds.includes(i.id),
        );
        const stockChanges = link
          ? await this.linkStock(
              tx,
              businessId,
              touched,
              write.menu,
              ctx.actor.userId,
              flags.settings.lowPortionThreshold,
            )
          : [];
        await tx.auditLog.create({
          data: {
            businessId,
            userId: ctx.actor.userId,
            action: 'catalog.import',
            resource: 'menu_item',
            resourceId: businessId,
            details: {
              rows: records.length,
              created: applied.outcomes.filter((o) => o.action === 'create')
                .length,
              updated: applied.outcomes.filter((o) => o.action === 'update')
                .length,
              categoriesCreated: applied.categoriesCreated,
            } as object,
            ipAddress: ctx.actor.ipAddress,
            userAgent: ctx.actor.userAgent,
          },
        });
        return {
          result: applied,
          menu: write.menu,
          revision: write.revision,
          written: write.written,
          stockChanges,
        };
      }, ITEMS_TX);
    } catch (e) {
      throw catalogWriteError(e);
    }
    if (out.written) {
      emitCatalogChanged(
        this.events,
        businessId,
        out.revision,
        catalogScopesForSections(['categories', 'items']),
      );
    }
    if (flags.enabled && out.stockChanges.length) {
      emitCatalogStockState(this.events, businessId, out.stockChanges);
    }
    // After the rows commit: the photos are fetched in the background and
    // never fail a row.
    const pending = await this.images.upsertTasks(
      businessId,
      ctx.runId ?? null,
      out.result.images,
      ctx.actor.userId,
    );
    await this.images.enqueue(businessId, pending);
    return {
      outcomes: out.result.outcomes,
      totals: {
        categoriesCreated: out.result.categoriesCreated,
        images: pending.length,
      },
      notices: this.notices(out.result, out.menu, facts.retail),
    };
  }

  private async linkStock(
    tx: Prisma.TransactionClient,
    businessId: string,
    items: readonly MenuItem[],
    menu: MenuData,
    userId: string,
    lowThreshold: number,
  ) {
    const targets = items
      .filter((i) => i.variants?.length)
      .map((item) => ({
        item,
        variants: item.variants ?? [],
        category:
          menu.categories.find((c) => c.id === item.categoryId)?.name ?? '',
      }));
    if (!targets.length) return [];
    // `skip`: a SKU an archived or non-retail stock item holds leaves that
    // variant unlinked rather than failing the batch.
    const linked = await linkVariantStockInTx(tx, businessId, targets, userId, {
      unusable: 'skip',
    });
    if (!linked.linked) return [];
    return this.availability.recompute(
      tx,
      businessId,
      { menuItemIds: linked.menuItemIds },
      lowThreshold,
    );
  }
}
