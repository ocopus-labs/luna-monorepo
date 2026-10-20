import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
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
 * race with the listener, a new round or a refund is a no-op.
 */

/** Rows looked at per sweep; the next sweep picks up the rest. */
const BATCH = 200;
/** Leave the event-driven close its moment first. */
const GRACE_MS = 30_000;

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

  /** One pass; returns the ids it looked at. `now` is for tests. */
  async closeSettled(now: Date = new Date()): Promise<string[]> {
    const rows = await this.prisma.order.findMany({
      where: {
        status: 'serving',
        balanceDue: { lte: 0 },
        paymentStatus: { in: ['paid', 'partially_refunded'] },
        deletedAt: null,
        updatedAt: { lt: new Date(now.getTime() - GRACE_MS) },
      },
      orderBy: { updatedAt: 'asc' },
      take: BATCH,
      select: { id: true, restaurantId: true },
    });
    for (const row of rows) {
      // Never throws: it logs and leaves the order for the next sweep.
      await this.orderService.closeWhenSettled({
        businessId: row.restaurantId,
        orderId: row.id,
        cause: 'settlement',
      });
    }
    if (rows.length > 0) {
      this.logger.log(`Settled-order sweep looked at ${rows.length} order(s)`);
    }
    return rows.map((r) => r.id);
  }
}
