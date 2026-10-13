import { Logger } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Hourly counters for the push caps (pwa-brief §6.3 steps 6–7) and the
 * once-a-day-per-item low-stock rule (E5). Shared across API instances
 * through Redis when `REDIS_URL` is set.
 *
 * **Fails open** like the QR caps: without Redis, or on a Redis error, a
 * count reads as `null` and the push goes out. The caps are an abuse brake
 * on top of the QR blocklist and throttles; dropping real order alerts
 * because a cache is down would be the worse failure.
 */
export interface PushCounterStore {
  /** Add `by` to `key`; the first hit starts a `ttlMs` window. Null when unavailable. */
  incrBy(key: string, by: number, ttlMs: number): Promise<number | null>;
}

export interface PushCounterRedis {
  incrby(key: string, by: number): Promise<number>;
  pexpire(key: string, ms: number): Promise<number>;
}

const logger = new Logger('PushCaps');

export class RedisPushCounterStore implements PushCounterStore {
  constructor(
    private readonly redis: PushCounterRedis | null,
    private readonly prefix = 'push:cap:',
  ) {}

  async incrBy(key: string, by: number, ttlMs: number): Promise<number | null> {
    if (!this.redis) return null;
    try {
      const n = await this.redis.incrby(this.prefix + key, by);
      // A fixed window from the first hit.
      if (n === by) await this.redis.pexpire(this.prefix + key, ttlMs);
      return n;
    } catch (err) {
      logger.warn(`Push counter failed (allowing): ${(err as Error).message}`);
      return null;
    }
  }
}

/** A Redis connection for the counters, or null without `REDIS_URL` (and in unit tests). */
export function pushCounterRedis(
  env: NodeJS.ProcessEnv = process.env,
): Redis | null {
  const url = env.NODE_ENV === 'test' ? undefined : env.REDIS_URL;
  if (!url) return null;
  const redis = new Redis(url, {
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
    connectionName: 'push-caps',
    lazyConnect: false,
  });
  redis.on('error', (err) => logger.warn(`Redis error: ${err.message}`));
  return redis;
}

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

export const capKeys = {
  business: (businessId: string) => `b:${businessId}`,
  user: (businessId: string, userId: string) => `u:${businessId}:${userId}`,
  lowStockItem: (businessId: string, itemId: string, day: string) =>
    `stock:${businessId}:${itemId}:${day}`,
};
