import { Logger } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Sliding-hour counters for the QR anti-abuse caps (BE-OO-26, BE-OO-27):
 * per-device and per-phone orders, wrong table-PIN attempts.
 *
 * Shared across instances through Redis when `REDIS_URL` is set, like the
 * throttler storage and the cron lock. **Fails open**: with no Redis, or a
 * Redis error, every read answers `null` and the caller allows the request.
 * These caps sit on top of the per-IP throttle, which still applies, and a
 * QR order still needs a staff accept; refusing every diner because a cache
 * is down would be the worse failure.
 */
export interface QrCounterStore {
  /** The current count for `key`, or null when the store is unavailable. */
  get(key: string): Promise<number | null>;
  /**
   * Add one to `key`; the first hit starts a `ttlMs` window. Returns the new
   * count, or null when the store is unavailable.
   */
  incr(key: string, ttlMs: number): Promise<number | null>;
}

/** The subset of ioredis the store uses, so tests can pass a fake. */
export interface CounterRedisClient {
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<number>;
}

const logger = new Logger('QrCounterStore');

export class RedisQrCounterStore implements QrCounterStore {
  constructor(
    private readonly redis: CounterRedisClient | null,
    private readonly prefix = 'qr:abuse:',
  ) {}

  async get(key: string): Promise<number | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(this.prefix + key);
      return raw === null ? 0 : Number(raw) || 0;
    } catch (err) {
      logger.warn(`Counter read failed (allowing): ${(err as Error).message}`);
      return null;
    }
  }

  async incr(key: string, ttlMs: number): Promise<number | null> {
    if (!this.redis) return null;
    try {
      const n = await this.redis.incr(this.prefix + key);
      // The window starts at the first hit, so it is fixed, not extended.
      if (n === 1) await this.redis.pexpire(this.prefix + key, ttlMs);
      return n;
    } catch (err) {
      logger.warn(`Counter write failed (allowing): ${(err as Error).message}`);
      return null;
    }
  }
}

let shared: QrCounterStore | null = null;
let sharedRedis: Redis | null = null;

/** The process-wide store: Redis-backed when `REDIS_URL` is set. */
export function getQrCounterStore(): QrCounterStore {
  if (shared) return shared;
  // Unit tests never reach a real Redis because a .env was loaded.
  const url =
    process.env.NODE_ENV === 'test' ? undefined : process.env.REDIS_URL;
  if (url) {
    sharedRedis = new Redis(url, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectionName: 'qr-abuse',
    });
    sharedRedis.on('error', (err) =>
      logger.warn(`Redis error: ${err.message}`),
    );
  }
  shared = new RedisQrCounterStore(sharedRedis);
  return shared;
}

/** Test seam: replace (or reset with `null`) the shared store. */
export function setQrCounterStoreForTests(store: QrCounterStore | null): void {
  shared = store;
}

/** Closes the shared Redis connection. Called on application shutdown. */
export async function closeQrCounterStore(): Promise<void> {
  const redis = sharedRedis;
  sharedRedis = null;
  shared = null;
  if (redis) await redis.quit().catch(() => redis.disconnect());
}
