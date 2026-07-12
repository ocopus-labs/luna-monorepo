import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';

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

  @Cron('*/5 * * * * *') // Every 5 seconds
  async pollOutbox() {
    const events = await this.prisma.outboxEvent.findMany({
      where: { processed: false },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });

    if (events.length === 0) return;

    for (const event of events) {
      try {
        if (event.type.startsWith('order.')) {
          const payload = event.payload as Record<string, unknown>;
          const orderId = payload.orderId as string | undefined;
          await this.orderEventsQueue.add(
            event.type,
            { ...payload, type: event.type },
            orderId ? { jobId: `${event.type}:${orderId}` } : undefined,
          );
        }
        // Mark as processed
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { processed: true },
        });
      } catch (err) {
        this.logger.warn(`Failed to process outbox event ${event.id}: ${err}`);
      }
    }

    this.logger.debug(`Processed ${events.length} outbox events`);
  }
}
