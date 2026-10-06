import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';

/**
 * Cross-instance mutual exclusion for scheduled jobs.
 *
 * Every `@Cron` handler runs on every app instance. Without a lock, N
 * instances run each tick N times (double point expiry, duplicate expense
 * clones, duplicate auto-reorder POs — INF-07), and a slow tick overlaps the
 * next one on the same instance.
 *
 * With Redis: `SET key token PX ttl NX` acquires a lease, a renewal timer keeps
 * extending it while the job runs (so a job that outlives `ttlMs` is not
 * joined by a second runner), and release is a compare-and-delete so an
 * instance never frees a lease that expired and was taken by someone else.
 *
 * Without Redis (dev, single instance): an in-process guard only. That still
 * stops a slow tick from overlapping the next one, which is all a single
 * instance needs.
 *
 * Fails closed: if Redis errors while acquiring, the tick is skipped rather
 * than run unguarded. Every scheduled job here is safe to miss one tick; none
 * is safe to run twice.
 */

/** The subset of ioredis this helper uses, so tests can pass a fake. */
export interface LockRedisClient {
  set(
    key: string,
    value: string,
    px: 'PX',
    ttlMs: number,
    nx: 'NX',
  ): Promise<string | null>;
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

export interface RunExclusiveOptions {
  /**
   * Lease length. The lease is renewed every `ttlMs / 3` while the job runs,
   * so this only bounds how long a crashed holder blocks the next run.
   * Default 5 minutes.
   */
  ttlMs?: number;
}

export type RunExclusiveResult<T> =
  { ran: true; result: T } | { ran: false; reason: 'locked' | 'error' };

const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

const DEFAULT_TTL_MS = 5 * 60 * 1000;

export class DistributedLock {
  private readonly logger = new Logger(DistributedLock.name);
  /** Locks held by this process, so overlapping local ticks skip early. */
  private readonly held = new Set<string>();

  constructor(
    private readonly redis: LockRedisClient | null,
    private readonly prefix = 'lock:cron:',
  ) {}

  get distributed(): boolean {
    return this.redis !== null;
  }

  async runExclusive<T>(
    name: string,
    fn: () => Promise<T> | T,
    options: RunExclusiveOptions = {},
  ): Promise<RunExclusiveResult<T>> {
    const ttlMs = Math.max(1000, options.ttlMs ?? DEFAULT_TTL_MS);

    if (this.held.has(name)) {
      return { ran: false, reason: 'locked' };
    }
    this.held.add(name);

    const key = `${this.prefix}${name}`;
    const token = randomUUID();
    let renewTimer: NodeJS.Timeout | undefined;

    try {
      if (this.redis) {
        let acquired: string | null;
        try {
          acquired = await this.redis.set(key, token, 'PX', ttlMs, 'NX');
        } catch (err) {
          this.logger.error(
            `Could not acquire lock "${name}"; skipping this run: ${(err as Error).message}`,
          );
          return { ran: false, reason: 'error' };
        }
        if (acquired !== 'OK') {
          return { ran: false, reason: 'locked' };
        }

        const redis = this.redis;
        renewTimer = setInterval(
          () => {
            redis.eval(RENEW_SCRIPT, 1, key, token, ttlMs).catch((err) => {
              this.logger.warn(
                `Failed to renew lock "${name}": ${(err as Error).message}`,
              );
            });
          },
          Math.floor(ttlMs / 3),
        );
        renewTimer.unref?.();
      }

      const result = await fn();
      return { ran: true, result };
    } finally {
      if (renewTimer) clearInterval(renewTimer);
      if (this.redis && renewTimer) {
        await this.redis
          .eval(RELEASE_SCRIPT, 1, key, token)
          .catch((err) =>
            this.logger.warn(
              `Failed to release lock "${name}" (it will expire): ${(err as Error).message}`,
            ),
          );
      }
      this.held.delete(name);
    }
  }
}

// ─── Process-wide instance used by @CronLock ──────────────────────────────

let sharedLock: DistributedLock | null = null;
let sharedRedis: Redis | null = null;

/**
 * The lock shared by every `@CronLock` handler. Redis-backed when `REDIS_URL`
 * is set, in-process otherwise. Created lazily on first use.
 */
export function getCronLock(): DistributedLock {
  if (sharedLock) return sharedLock;

  // Unit tests call cron methods directly; never let them reach a real Redis
  // just because a .env with REDIS_URL was loaded along the way.
  const redisUrl =
    process.env.NODE_ENV === 'test' ? undefined : process.env.REDIS_URL;
  if (redisUrl) {
    sharedRedis = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      commandTimeout: 5000,
      connectionName: 'cron-lock',
    });
    sharedRedis.on('error', (err) =>
      new Logger('CronLock').warn(`Redis error: ${err.message}`),
    );
    sharedLock = new DistributedLock(sharedRedis);
  } else {
    if (process.env.NODE_ENV === 'production') {
      new Logger('CronLock').warn(
        'REDIS_URL is not set: cron locks are in-process only. Run exactly ' +
          'one app instance, or every instance will run every scheduled job.',
      );
    }
    sharedLock = new DistributedLock(null);
  }
  return sharedLock;
}

/** Test seam: replace (or reset with `null`) the shared lock. */
export function setCronLockForTests(lock: DistributedLock | null): void {
  sharedLock = lock;
}

/** Closes the shared Redis connection. Called on application shutdown. */
export async function closeCronLock(): Promise<void> {
  const redis = sharedRedis;
  sharedRedis = null;
  sharedLock = null;
  if (redis) {
    await redis.quit().catch(() => redis.disconnect());
  }
}

/**
 * Method decorator: run the method under `getCronLock()` so only one instance
 * executes each tick and a tick that overlaps a still-running one is skipped
 * (the call then resolves to `undefined`).
 *
 * Order-independent with `@Cron`: Nest's `SetMetadata` stores metadata on the
 * function object, so the wrapper copies whatever metadata is already on the
 * original across.
 *
 * ```ts
 * @Cron(CronExpression.EVERY_DAY_AT_1AM)
 * @CronLock('expense:recurring')
 * async processRecurringExpenses() { ... }
 * ```
 */
export function CronLock(
  name: string,
  options: RunExclusiveOptions = {},
): MethodDecorator {
  return (_target, propertyKey, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    const logger = new Logger('CronLock');

    const wrapped = async function (this: unknown, ...args: unknown[]) {
      const outcome = await getCronLock().runExclusive(
        name,
        (): unknown => original.apply(this, args) as unknown,
        options,
      );
      if (outcome.ran === true) return outcome.result;
      const { reason } = outcome as { reason: string };
      logger.debug(`Skipped ${String(propertyKey)} ("${name}"): ${reason}`);
      return undefined;
    };

    for (const key of Reflect.getMetadataKeys(original)) {
      Reflect.defineMetadata(key, Reflect.getMetadata(key, original), wrapped);
    }
    Object.defineProperty(wrapped, 'name', { value: original.name });

    descriptor.value = wrapped;
    return descriptor;
  };
}
