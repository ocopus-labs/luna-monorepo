import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DIRECT_FLOW_ORDER_TYPES } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OrderService } from './order.service';

/**
 * QA P0-1 safety net. A kitchen-done order (`serving`) that is paid in full
 * closes on the payment's `order.money_changed` event (`closeWhenSettled`),
 * after the payment commits. If that listener never ran (a restart between
 * the commit and the event, a lock timeout under load), the order would sit
 * paid and open with its table held. Every minute this closes any such order
 * older than half a minute, through the same locked, idempotent path, so a
 * race with the listener, a new round or a refund is a no-op. A prepaid
 * dine-in order whose party is still at the table is looked at and left
 * open (`closesOnSettle`). ORD-1: a `direct` order (counter, service) has
 * no kitchen-done step, so a settled one is looked for while `active`.
 * CQ-23 (PD-14): a paid takeaway closes once the kitchen is done (`ready`)
 * or at once with no kitchen screen (`paidTakeaways`).
 */

/** Rows looked at per sweep; the next sweep picks up the rest. */
const BATCH = 200;
/** Leave the event-driven close its moment first. */
const GRACE_MS = 30_000;
/**
 * CQ-23: the PD-14 pass looks back this far only. Older paid tickets are the
 * one-time clear's (`scripts/clear-stale-kitchen-tickets.ts`, dry run first),
 * never closed in bulk by a deploy.
 */
const PAID_TAKEAWAY_WINDOW_MS = 24 * 3_600_000;

@Injectable()
export class SettledOrderSweepService {
  private readonly logger = new Logger(SettledOrderSweepService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderService: OrderService,
  ) {}

  @Cron('0 * * * * *')
  @CronLock('order:settled-close', { ttlMs: 50 * 1000 })
  async sweep(): Promise<void> {
    await this.closeSettled();
  }

  /**
   * Where the seated pass got to. A prepaid dine-in order at a table stays
   * open on purpose while its party eats (QA-1 follow-up), so those rows are
   * walked in id order across sweeps instead of oldest first: rows that stay
   * open can't starve the rest.
   */
  private seatedCursor: string | null = null;

  /** One pass; returns the ids it looked at. `now` is for tests. */
  async closeSettled(now: Date = new Date()): Promise<string[]> {
    const due = {
      status: 'serving',
      balanceDue: { lte: 0 },
      paymentStatus: { in: ['paid', 'partially_refunded'] },
      deletedAt: null,
      updatedAt: { lt: new Date(now.getTime() - GRACE_MS) },
    };
    const select = { id: true, businessId: true } as const;
    // Takeaway, delivery, online, dine-in with no table: they close when settled.
    const unseated = await this.prisma.order.findMany({
      where: {
        ...due,
        OR: [{ orderType: { not: 'dine_in' } }, { tableId: null }],
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select,
    });
    // Dine-in at a table: closes only if paid after kitchen done or the
    // party left (`closeWhenSettled` decides, under the order lock).
    const seatedWhere = {
      ...due,
      orderType: 'dine_in',
      tableId: { not: null },
    };
    let seated = await this.prisma.order.findMany({
      where: {
        ...seatedWhere,
        ...(this.seatedCursor && { id: { gt: this.seatedCursor } }),
      },
      orderBy: { id: 'asc' },
      take: BATCH,
      select,
    });
    if (seated.length === 0 && this.seatedCursor) {
      this.seatedCursor = null;
      seated = await this.prisma.order.findMany({
        where: seatedWhere,
        orderBy: { id: 'asc' },
        take: BATCH,
        select,
      });
    }
    this.seatedCursor =
      seated.length === BATCH ? (seated[seated.length - 1]?.id ?? null) : null;
    // ORD-1: counter and service orders close from `active` once settled.
    const direct = await this.prisma.order.findMany({
      where: {
        ...due,
        status: 'active',
        orderType: { in: [...DIRECT_FLOW_ORDER_TYPES] },
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select,
    });
    const takeaway = await this.paidTakeaways(due, select, now);
    const rows = [...unseated, ...seated, ...direct, ...takeaway];
    for (const row of rows) {
      // Never throws: it logs and leaves the order for the next sweep.
      await this.orderService.closeWhenSettled({
        businessId: row.businessId,
        orderId: row.id,
        cause: 'settlement',
      });
    }
    if (rows.length > 0) {
      this.logger.log(`Settled-order sweep looked at ${rows.length} order(s)`);
    }
    return rows.map((r) => r.id);
  }

  /**
   * CQ-23 (PD-14): a paid takeaway, online or tableless dine-in order the
   * kitchen is done with (`ready`), or one at a business that has no kitchen
   * screen switched on, still open. The payment's or the last line's event
   * closes it; this catches a missed one (`closeWhenSettled` decides,
   * reading the plan too).
   */
  private paidTakeaways(
    due: Prisma.OrderWhereInput,
    select: { id: true; businessId: true },
    now: Date,
  ) {
    const recent = new Date(now.getTime() - PAID_TAKEAWAY_WINDOW_MS);
    return this.prisma.order.findMany({
      where: {
        ...due,
        status: { in: ['active', 'preparing', 'ready'] },
        createdAt: { gte: recent },
        AND: [
          {
            OR: [
              { orderType: { in: ['takeaway', 'online'] } },
              { orderType: 'dine_in', tableId: null },
            ],
          },
          {
            OR: [
              { status: 'ready' },
              { business: { NOT: { enabledFeatures: { has: 'kds' } } } },
            ],
          },
        ],
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select,
    });
  }
}
