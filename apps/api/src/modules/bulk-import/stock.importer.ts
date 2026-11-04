import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { dec, roundMoney } from 'src/lib/inventory';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  StockAvailabilityService,
  loadInventoryFlags,
  postMovements,
} from 'src/modules/inventory';
import { LedgerOpeningService, endOfDayExclusive } from 'src/modules/ledger';
import { PrismaService } from 'src/modules/prisma';
import {
  openingKey,
  openingMovements,
  planStockRows,
  prepareStockRows,
  stockCodes,
  stockItemsSql,
  type StockItemRow,
  type StockLookups,
} from './import-stock';
import type { ImportRecord } from './import-records';
import type {
  EntityImporter,
  ImportContext,
  ImportNotice,
  ImportResult,
} from './importer';

type Db = PrismaService | Prisma.TransactionClient;

const STOCK_TX = { timeout: 60_000, maxWait: 10_000 } as const;

/** Lookups per this many codes (one `ANY` array each). */
const CHUNK = 5_000;

/**
 * RX-16 opening stock. Read-only planning over the outlet's stock items; a
 * batch posts its `add` movements in one transaction under a per-outlet
 * import lock (`pg_advisory_xact_lock`, released at commit), re-reading
 * which items already have an imported opening inside it, so two batches
 * (or two tabs) can never post an item twice. The books hear one
 * `stock_movement` per batch (source id = the batch id).
 */
@Injectable()
export class StockImporter implements EntityImporter {
  readonly entity = 'stock' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly events: EventEmitter2,
    private readonly opening: LedgerOpeningService,
  ) {}

  /**
   * When opening stock is dated: on the opening balances' go-live day while
   * they are a draft (the last second of that day, so the books count it
   * in the stock the wizard moves into equity), otherwise now. A posted
   * opening means this stock arrives after go-live: an adjustment today.
   */
  private async dating(
    businessId: string,
  ): Promise<{ at?: Date; notice: ImportNotice | null }> {
    const target = await this.opening.importTarget(businessId);
    if (target.status === 'posted') {
      return { notice: { code: 'stock_after_opening' } };
    }
    if (target.status !== 'draft' || !target.goLiveDate) {
      return { notice: null };
    }
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    const end = endOfDayExclusive(
      target.goLiveDate,
      biz?.timezone || 'Asia/Kolkata',
    );
    const at = new Date(Math.min(end.getTime() - 1000, Date.now()));
    return {
      at,
      notice: { code: 'stock_dated', goLiveDate: target.goLiveDate },
    };
  }

  prepare(records: ImportRecord[]): void {
    prepareStockRows(records);
  }

  private async lookups(
    db: Db,
    businessId: string,
    records: readonly ImportRecord[],
  ): Promise<StockLookups> {
    const codes = stockCodes(records);
    const items: StockItemRow[] = [];
    for (
      let i = 0;
      i < Math.max(codes.skus.length, codes.barcodes.length);
      i += CHUNK
    ) {
      items.push(
        ...(await db.$queryRaw<StockItemRow[]>(
          stockItemsSql(businessId, {
            skus: codes.skus.slice(i, i + CHUNK),
            barcodes: codes.barcodes.slice(i, i + CHUNK),
          }),
        )),
      );
    }
    const unique = [...new Map(items.map((it) => [it.id, it])).values()];
    const opened = new Set<string>();
    for (let i = 0; i < unique.length; i += CHUNK) {
      const keys = unique.slice(i, i + CHUNK).map((it) => openingKey(it.id));
      const rows = await db.stockTransaction.findMany({
        where: { businessId, idempotencyKey: { in: keys } },
        select: { inventoryItemId: true },
      });
      for (const r of rows) opened.add(r.inventoryItemId);
    }
    const biz = await db.business.findUnique({
      where: { id: businessId },
      select: { name: true, slug: true },
    });
    const outletNames = new Set(
      [biz?.name, biz?.slug]
        .filter((s): s is string => !!s)
        .map((s) => s.trim().toLowerCase()),
    );
    return { items: unique, opened, outletNames };
  }

  async dryRun(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const plan = planStockRows(
      records,
      await this.lookups(this.prisma, ctx.businessId, records),
    );
    const { notice } = await this.dating(ctx.businessId);
    return {
      outcomes: plan.outcomes,
      totals: { stockValue: plan.value.toFixed(2) },
      notices: notice ? [notice] : [],
    };
  }

  async apply(
    ctx: ImportContext,
    records: readonly ImportRecord[],
    batchId: string,
  ): Promise<ImportResult> {
    const { businessId } = ctx;
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const dating = await this.dating(businessId);
    const out = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bulk-import:stock:${businessId}`}))`;
      const plan = planStockRows(
        records,
        await this.lookups(tx, businessId, records),
      );
      if (!plan.movements.length) return { plan, posted: dec(0), changes: [] };
      const posted = await postMovements(
        tx,
        businessId,
        openingMovements(
          plan,
          batchId,
          { userId: ctx.actor.userId, name: ctx.actor.name },
          dating.at,
        ),
      );
      const value = roundMoney(posted.reduce((s, m) => s.add(m.value), dec(0)));
      await tx.auditLog.create({
        data: {
          businessId,
          userId: ctx.actor.userId,
          action: 'inventory.opening_import',
          resource: 'inventory',
          resourceId: batchId,
          details: { items: posted.length, value: value.toFixed(2) } as object,
          ipAddress: ctx.actor.ipAddress,
          userAgent: ctx.actor.userAgent,
        },
      });
      const changes = await this.availability.recompute(
        tx,
        businessId,
        { inventoryItemIds: posted.map((m) => m.inventoryItemId) },
        flags.settings.lowPortionThreshold,
      );
      return { plan, posted: value, changes };
    }, STOCK_TX);
    if (flags.enabled && out.changes.length) {
      emitCatalogStockState(this.events, businessId, out.changes);
    }
    return {
      outcomes: out.plan.outcomes,
      // What the stock ledger took (equals the plan's value: same rounding).
      totals: { stockValue: out.posted.toFixed(2) },
      notices: dating.notice ? [dating.notice] : [],
    };
  }
}
