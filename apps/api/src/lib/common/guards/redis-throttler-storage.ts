import { Logger } from '@nestjs/common';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';

/**
 * Throttler counters in Redis, so the limits are shared by every instance
 * instead of multiplying by the instance count (INF-04).
 *
 * Fails open: if Redis is unreachable the request is let through (and the
 * failure logged, at most once a minute) rather than every API call turning
 * into a 500. Losing rate limiting for the length of a Redis outage is the
 * lesser harm; the in-app per-phone/per-email limits still apply.
 */
export class RedisThrottlerStorage extends ThrottlerStorageRedisService {
  private readonly logger = new Logger('ThrottlerStorage');
  private lastErrorLogAt = 0;

  constructor(redisUrl: string) {
    super(redisUrl, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectionName: 'throttler',
    });
    this.redis.on('error', (err: Error) => this.logError(err));
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    try {
      return await super.increment(
        key,
        ttl,
        limit,
        blockDuration,
        throttlerName,
      );
    } catch (err) {
      this.logError(err as Error);
      return {
        totalHits: 0,
        timeToExpire: 0,
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }

  private logError(err: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt < 60_000) return;
    this.lastErrorLogAt = now;
    this.logger.error(
      `Redis throttler storage unavailable, failing open: ${err.message}`,
    );
  }
}
