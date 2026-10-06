import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CronLock } from 'src/lib/locks';

/**
 * Polls the OutboxEvent table for unprocessed events and enqueues
 * them to the appropriate BullMQ queue. Runs every 5 seconds.
 *
 * This guarantees at-least-once delivery: events written inside a
 * DB transaction are picked up even if the process crashed before
 * enqueuing them directly.
 */
@Injectable()
export class OutboxPollerService {
  private readonly logger = new Logger(OutboxPollerService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('order-events') private readonly orderEventsQueue: Queue,
  ) {}

  /**
   * Claims a batch with `FOR UPDATE SKIP LOCKED` inside a transaction, so two
   * pollers (two instances, or a slow tick overlapping the next) never pick up
   * the same row: the second one skips rows the first has locked. Rows are
   * marked processed in the same transaction, after they are enqueued; if the
   * process dies mid-batch the transaction rolls back and the rows are picked
   * up again (at-least-once, deduped downstream by the BullMQ jobId).
   *
   * `@CronLock` additionally keeps a single poller running at a time.
   */
  @Cron('*/5 * * * * *') // Every 5 seconds
  @CronLock('outbox:poll', { ttlMs: 60 * 1000 })
  async pollOutbox() {
    const processedCount = await this.prisma.$transaction(
      async (tx) => {
        const events = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "type", "payload"
          FROM "outbox_events"
          WHERE "processed" = false
          ORDER BY "created_at" ASC
          LIMIT 50
          FOR UPDATE SKIP LOCKED`;

        if (events.length === 0) return 0;

        const done: string[] = [];
        for (const event of events) {
          try {
            if (event.type.startsWith('order.')) {
              const payload = (event.payload ?? {}) as Record<string, unknown>;
              const orderId = payload.orderId as string | undefined;
              await this.orderEventsQueue.add(
                event.type,
                { ...payload, type: event.type },
                orderId ? { jobId: `${event.type}:${orderId}` } : undefined,
              );
            }
            done.push(event.id);
          } catch (err) {
            this.logger.warn(
              `Failed to process outbox event ${event.id}: ${err}`,
            );
          }
        }

        if (done.length > 0) {
          await tx.outboxEvent.updateMany({
            where: { id: { in: done } },
            data: { processed: true },
          });
        }
        return done.length;
      },
      { maxWait: 5_000, timeout: 30_000 },
    );

    if (processedCount > 0) {
      this.logger.debug(`Processed ${processedCount} outbox events`);
    }
  }
}

interface OutboxRow {
  id: string;
  type: string;
  payload: unknown;
}
