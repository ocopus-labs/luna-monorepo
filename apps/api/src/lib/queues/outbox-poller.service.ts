import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CronLock } from 'src/lib/locks';
import { orderEventJobId } from './order-event-job';

/** Rows claimed per tick. */
export const OUTBOX_BATCH_SIZE = 50;
/**
 * Failed enqueues before a row is dead-lettered. With the backoff below that
 * is about 67 minutes of retrying, so a short Redis blip never dead-letters
 * anything; a longer outage can, and `scripts/redrive-outbox.ts --requeue-dead`
 * puts those rows back.
 */
export const OUTBOX_MAX_ATTEMPTS = 12;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_CAP_MS = 15 * 60 * 1000;
const LAST_ERROR_MAX = 1_000;

/** Delay before retry number `attempts + 1`: 5 s, 10 s, 20 s, … capped at 15 min. */
export function outboxBackoffMs(attempts: number): number {
  return Math.min(
    BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1),
    BACKOFF_CAP_MS,
  );
}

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
   * up again (at-least-once, deduped downstream by the BullMQ jobId, which
   * `OrderEventListener` builds the same way).
   *
   * A row whose enqueue throws is not left at the head of the queue: its
   * attempt is recorded with the error, it waits out a backoff
   * (`next_attempt_at`) while newer rows go ahead, and after
   * `OUTBOX_MAX_ATTEMPTS` it is dead-lettered (`dead_lettered_at`) and never
   * polled again.
   *
   * `@CronLock` additionally keeps a single poller running at a time.
   */
  @Cron('*/5 * * * * *') // Every 5 seconds
  @CronLock('outbox:poll', { ttlMs: 60 * 1000 })
  async pollOutbox() {
    const result = await this.prisma.$transaction(
      async (tx) => {
        // `next_attempt_at` is a UTC timestamp(3); compare in UTC whatever
        // the session time zone is.
        const events = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "type", "payload", "attempts", "created_at"
          FROM "outbox_events"
          WHERE "processed" = false
            AND "dead_lettered_at" IS NULL
            AND "next_attempt_at" <= (now() AT TIME ZONE 'UTC')
          ORDER BY "created_at" ASC
          LIMIT ${OUTBOX_BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;

        if (events.length === 0) return { done: 0, failed: 0 };

        const done: string[] = [];
        let failed = 0;
        for (const event of events) {
          try {
            await this.enqueue(event);
            done.push(event.id);
          } catch (err) {
            failed++;
            await this.recordFailure(tx, event, err);
          }
        }

        if (done.length > 0) {
          await tx.outboxEvent.updateMany({
            where: { id: { in: done } },
            data: { processed: true },
          });
        }
        return { done: done.length, failed };
      },
      { maxWait: 5_000, timeout: 30_000 },
    );

    if (result.done > 0 || result.failed > 0) {
      this.logger.debug(
        `Outbox tick: ${result.done} processed, ${result.failed} failed`,
      );
    }
  }

  private async enqueue(event: OutboxRow): Promise<void> {
    if (!event.type.startsWith('order.')) return;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const orderId = payload.orderId as string | undefined;
    await this.orderEventsQueue.add(
      event.type,
      {
        ...payload,
        type: event.type,
        // The order's own time, for consumers that care when it happened
        // (usage is not counted here: consumeOrderQuota does that in the
        // order transaction).
        occurredAt: toIso(event.created_at),
      },
      orderId ? { jobId: orderEventJobId(event.type, orderId) } : undefined,
    );
  }

  private async recordFailure(
    tx: Prisma.TransactionClient,
    event: OutboxRow,
    err: unknown,
  ): Promise<void> {
    const attempts = Number(event.attempts ?? 0) + 1;
    const message = (
      err instanceof Error ? err.message : (JSON.stringify(err) ?? 'unknown')
    ).slice(0, LAST_ERROR_MAX);
    const deadLetter = attempts >= OUTBOX_MAX_ATTEMPTS;
    const now = Date.now();
    await tx.outboxEvent.update({
      where: { id: event.id },
      data: {
        attempts,
        lastError: message,
        nextAttemptAt: new Date(now + outboxBackoffMs(attempts)),
        deadLetteredAt: deadLetter ? new Date(now) : null,
      },
    });
    if (deadLetter) {
      this.logger.error(
        `Outbox event ${event.id} (${event.type}) dead-lettered after ${attempts} attempts: ${message}`,
      );
    } else {
      this.logger.warn(
        `Failed to process outbox event ${event.id} (attempt ${attempts}/${OUTBOX_MAX_ATTEMPTS}): ${message}`,
      );
    }
  }
}

function toIso(value: Date | string | null | undefined): string {
  const at = value ? new Date(value) : new Date();
  return Number.isNaN(at.getTime())
    ? new Date().toISOString()
    : at.toISOString();
}

interface OutboxRow {
  id: string;
  type: string;
  payload: unknown;
  attempts?: number | null;
  created_at?: Date | string | null;
}
