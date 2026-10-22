import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CronLock } from 'src/lib/locks';
import { orderEventJobId } from './order-event-job';
import { analyticsJobId } from './product-analytics-job';
import {
  GUEST_NOTIFY_QUEUE,
  bookingJobFromOutbox,
} from 'src/modules/guest-notify/guest-notify-queue';

/** Rows claimed per batch. */
export const OUTBOX_BATCH_SIZE = 100;
/** Batches per tick at most, so one tick drains up to 2,000 rows. */
export const OUTBOX_MAX_BATCHES_PER_TICK = 20;
/** Stop starting new batches after this long (well inside the 60 s lock). */
export const OUTBOX_TICK_BUDGET_MS = 20_000;
/**
 * How long a claimed row stays invisible to other pollers. If the poller dies
 * (or Redis hangs) between claiming and marking a row, the row becomes due
 * again after this and is enqueued again (at-least-once).
 */
export const OUTBOX_LEASE_SECONDS = 120;
/**
 * Failed enqueues before a row is dead-lettered. With the backoff below that
 * is about 67 minutes of retrying, so a short Redis blip never dead-letters
 * anything; a longer outage can, and `scripts/redrive-outbox.ts --requeue-dead`
 * puts those rows back.
 */
export const OUTBOX_MAX_ATTEMPTS = 12;
/** Processed rows older than this are deleted by the daily prune. */
export const OUTBOX_RETENTION_DAYS = 7;
export const OUTBOX_PRUNE_BATCH = 5_000;
const OUTBOX_PRUNE_MAX_BATCHES = 200;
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
 * Polls the OutboxEvent table for unprocessed events and enqueues them to the
 * appropriate BullMQ queue (every 15 s): `order.*` → `order-events`,
 * `analytics.*` → `product-analytics` (a staff erasure's PostHog person
 * delete, PostHog plan PR 6), `booking.*` → `guest-notify` (CX11: the
 * guest's booking messages, same job id as the listener's fast path); any
 * other type is marked processed as is.
 *
 * This guarantees at-least-once delivery: events written inside a DB
 * transaction are picked up even if the process crashed before enqueuing
 * them directly. `OrderEventListener` already enqueues each event right after
 * the order commits, with the same job id, so this is the safety net and a
 * second add is a no-op.
 */
@Injectable()
export class OutboxPollerService {
  private readonly logger = new Logger(OutboxPollerService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('order-events') private readonly orderEventsQueue: Queue,
    @InjectQueue('product-analytics')
    private readonly productAnalyticsQueue: Queue,
    @Optional()
    @InjectQueue(GUEST_NOTIFY_QUEUE)
    private readonly guestNotifyQueue?: Queue,
  ) {}

  /**
   * Claim, enqueue, mark — with no transaction held across Redis.
   *
   * 1. **Claim** a batch in one statement: `FOR UPDATE SKIP LOCKED` picks due
   *    rows no other poller is claiming, and the same statement pushes their
   *    `next_attempt_at` out by a lease (`OUTBOX_LEASE_SECONDS`), then commits.
   *    Two pollers never take the same row while its lease runs.
   * 2. **Enqueue** outside any transaction: one `addBulk` round trip; if that
   *    throws, each row is added on its own so one bad row can't hold back
   *    the rest.
   * 3. **Mark** the delivered rows processed. A failed row records the
   *    attempt and error and waits out its backoff (replacing the lease);
   *    after `OUTBOX_MAX_ATTEMPTS` it is dead-lettered and never polled again.
   *
   * If the process dies between 1 and 3, the rows come due again when the
   * lease ends and are enqueued again: at-least-once, deduped downstream by
   * the BullMQ job id (`orderEventJobId`, the same one the listener uses).
   *
   * The previous version claimed and marked inside one interactive
   * transaction with up to 50 sequential `queue.add` calls in between: a pool
   * connection held idle-in-transaction for as long as Redis took (up to the
   * 30 s timeout), holding back the change feed's snapshot `xmin` for every
   * business meanwhile. It also drained at most 10 rows/s, below the order
   * rate of a busy deployment, so `outbox_events` only ever grew.
   *
   * `@CronLock` additionally keeps a single poller running at a time.
   */
  @Cron('*/15 * * * * *')
  @CronLock('outbox:poll', { ttlMs: 60 * 1000 })
  async pollOutbox() {
    const started = Date.now();
    let done = 0;
    let failed = 0;
    for (let batch = 0; batch < OUTBOX_MAX_BATCHES_PER_TICK; batch++) {
      const events = await this.claim();
      if (events.length === 0) break;
      const result = await this.deliver(events);
      done += result.done;
      failed += result.failed;
      if (
        events.length < OUTBOX_BATCH_SIZE ||
        Date.now() - started >= OUTBOX_TICK_BUDGET_MS
      ) {
        break;
      }
    }

    if (done > 0 || failed > 0) {
      this.logger.debug(`Outbox tick: ${done} processed, ${failed} failed`);
    }
  }

  /**
   * Deletes processed rows older than `OUTBOX_RETENTION_DAYS`, in batches so
   * no statement holds many row locks or runs long. Unprocessed and
   * dead-lettered rows are never deleted.
   */
  @Cron('0 40 3 * * *')
  @CronLock('outbox:prune', { ttlMs: 30 * 60 * 1000 })
  async pruneOutbox(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    let deleted = 0;
    for (let batch = 0; batch < OUTBOX_PRUNE_MAX_BATCHES; batch++) {
      const n = await this.prisma.$executeRaw`
        DELETE FROM "outbox_events"
        WHERE "id" IN (
          SELECT "id" FROM "outbox_events"
          WHERE "processed" = true AND "created_at" < ${cutoff}
          LIMIT ${OUTBOX_PRUNE_BATCH}
        )`;
      deleted += n;
      if (n < OUTBOX_PRUNE_BATCH) break;
    }
    if (deleted > 0) {
      this.logger.log(`Outbox prune: deleted ${deleted} processed rows`);
    }
    return deleted;
  }

  /** Step 1: claim due rows under a lease, in one committed statement. */
  private async claim(): Promise<OutboxRow[]> {
    // `next_attempt_at` is a UTC timestamp(3); compare and set in UTC whatever
    // the session time zone is.
    const rows = await this.prisma.$queryRaw<OutboxRow[]>`
      UPDATE "outbox_events"
      SET "next_attempt_at" = (now() AT TIME ZONE 'UTC') + (${OUTBOX_LEASE_SECONDS}::int * interval '1 second')
      WHERE "id" IN (
        SELECT "id"
        FROM "outbox_events"
        WHERE "processed" = false
          AND "dead_lettered_at" IS NULL
          AND "next_attempt_at" <= (now() AT TIME ZONE 'UTC')
        ORDER BY "created_at" ASC
        LIMIT ${OUTBOX_BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "type", "payload", "attempts", "created_at"`;
    // RETURNING has no order; keep oldest first.
    return [...rows].sort((a, b) => time(a.created_at) - time(b.created_at));
  }

  /** Steps 2 and 3: enqueue outside any transaction, then mark. */
  private async deliver(
    events: OutboxRow[],
  ): Promise<{ done: number; failed: number }> {
    const jobs = events.map((event) => ({ event, job: toJob(event) }));
    const done: string[] = jobs
      .filter((j) => j.job === null)
      .map((j) => j.event.id);
    const failures: Array<{ event: OutboxRow; err: unknown }> = [];

    // One addBulk per queue, so a Redis error on one queue's batch never
    // holds back the other's.
    for (const target of QUEUE_TARGETS) {
      const queued = jobs.filter(
        (j): j is { event: OutboxRow; job: OutboxJob } =>
          j.job !== null && j.job.queue === target,
      );
      if (queued.length === 0) continue;
      const queue = this.queueFor(target);
      let bulkOk = false;
      try {
        await queue.addBulk(
          queued.map(({ job }) => ({
            name: job.name,
            data: job.data,
            ...(job.opts ? { opts: job.opts } : {}),
          })),
        );
        bulkOk = true;
      } catch {
        // Fall through: find the row(s) that fail on their own.
      }
      if (bulkOk) {
        done.push(...queued.map((j) => j.event.id));
      } else {
        for (const { event, job } of queued) {
          try {
            await queue.add(job.name, job.data, job.opts);
            done.push(event.id);
          } catch (err) {
            failures.push({ event, err });
          }
        }
      }
    }

    // Record failures first, each on its own, so a DB blip on one doesn't skip
    // the rest. A row whose bookkeeping fails keeps its lease and comes back.
    for (const { event, err } of failures) {
      try {
        await this.recordFailure(event, err);
      } catch (recordErr) {
        this.logger.error(
          `Could not record the failed attempt of outbox event ${event.id}; it retries after its lease: ${String(recordErr)}`,
        );
      }
    }
    if (done.length > 0) {
      try {
        await this.prisma.outboxEvent.updateMany({
          where: { id: { in: done } },
          data: { processed: true },
        });
      } catch (err) {
        // Enqueued but not marked: the rows come due again after the lease
        // and are enqueued again with the same job ids (at-least-once).
        this.logger.error(
          `Could not mark ${done.length} delivered outbox events processed; they are re-enqueued after the ${OUTBOX_LEASE_SECONDS} s lease: ${String(err)}`,
        );
        throw err;
      }
    }
    return { done: done.length, failed: failures.length };
  }

  private queueFor(target: QueueTarget): Queue {
    if (target === 'order-events') return this.orderEventsQueue;
    if (target === GUEST_NOTIFY_QUEUE) return this.guestNotifyQueue;
    return this.productAnalyticsQueue;
  }

  private async recordFailure(event: OutboxRow, err: unknown): Promise<void> {
    const attempts = Number(event.attempts ?? 0) + 1;
    const message = (
      err instanceof Error ? err.message : (JSON.stringify(err) ?? 'unknown')
    ).slice(0, LAST_ERROR_MAX);
    const deadLetter = attempts >= OUTBOX_MAX_ATTEMPTS;
    const now = Date.now();
    await this.prisma.outboxEvent.update({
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

const QUEUE_TARGETS = [
  'order-events',
  'product-analytics',
  GUEST_NOTIFY_QUEUE,
] as const;
type QueueTarget = (typeof QUEUE_TARGETS)[number];

interface OutboxJob {
  queue: QueueTarget;
  name: string;
  data: Record<string, unknown>;
  opts?: { jobId: string };
}

/** The BullMQ job for a row, or null when the row has no queue (done as is). */
function toJob(event: OutboxRow): OutboxJob | null {
  if (event.type.startsWith('analytics.')) return toAnalyticsJob(event);
  if (event.type.startsWith('booking.')) {
    // An unreadable booking row has nothing to send: done as is.
    const job = bookingJobFromOutbox(event.type, event.payload);
    return job
      ? {
          queue: GUEST_NOTIFY_QUEUE,
          name: 'event',
          data: job.data as unknown as Record<string, unknown>,
          opts: { jobId: job.jobId },
        }
      : null;
  }
  if (!event.type.startsWith('order.')) return null;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const orderId = payload.orderId as string | undefined;
  return {
    queue: 'order-events',
    name: event.type,
    data: {
      ...payload,
      type: event.type,
      // The order's own time, for consumers that care when it happened
      // (usage is not counted here: consumeOrderQuota does that in the
      // order transaction).
      occurredAt: toIso(event.created_at),
    },
    ...(orderId
      ? { opts: { jobId: orderEventJobId(event.type, orderId) } }
      : {}),
  };
}

/**
 * A `product-analytics` job: one per person (`analyticsJobId`), so an
 * at-least-once re-enqueue is a no-op while the first job is kept.
 */
function toAnalyticsJob(event: OutboxRow): OutboxJob {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const distinctId =
    typeof payload.distinctId === 'string' ? payload.distinctId : undefined;
  return {
    queue: 'product-analytics',
    name: event.type,
    data: {
      ...payload,
      type: event.type,
      occurredAt: toIso(event.created_at),
    },
    ...(distinctId
      ? { opts: { jobId: analyticsJobId(event.type, distinctId) } }
      : {}),
  };
}

function time(value: Date | string | null | undefined): number {
  const t = value ? new Date(value).getTime() : 0;
  return Number.isNaN(t) ? 0 : t;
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
