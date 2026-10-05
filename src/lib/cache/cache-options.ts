import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { CacheManagerOptions } from '@nestjs/cache-manager';
import { Keyv } from 'keyv';
import KeyvRedis from '@keyv/redis';
import { createKeyv as createMemoryKeyv } from 'cacheable';

/** Default entry TTL for the shared cache (ms). */
export const CACHE_DEFAULT_TTL_MS = 60_000;

/** Upper bound on in-memory entries when Redis is not configured. */
export const MEMORY_CACHE_MAX_ENTRIES = 5000;

/** Keys are stored as `cache:<key>` so they never collide with BullMQ's. */
export const CACHE_NAMESPACE = 'cache';

const logger = new Logger('CacheConfig');

/**
 * Options for `CacheModule` in the `@nestjs/cache-manager` v3 /
 * `cache-manager` v7 shape, where stores are Keyv instances passed as
 * `stores`. The old v5 `store:` key is silently ignored by v7, which is how
 * the Redis store was being dropped and every instance cached alone (INF-03).
 *
 * - `REDIS_URL` set: a single Redis-backed Keyv, shared by all instances, so
 *   invalidations (feature flags, business context, user-businesses) reach
 *   every instance.
 * - Otherwise: an in-process LRU capped at {@link MEMORY_CACHE_MAX_ENTRIES}
 *   (the v7 default is an unbounded Map).
 */
export function createCacheOptions(
  config: Pick<ConfigService, 'get'>,
): CacheManagerOptions {
  const redisUrl = config.get<string>('REDIS_URL');

  if (redisUrl) {
    const store = new KeyvRedis(redisUrl);
    const keyv = new Keyv({ store, namespace: CACHE_NAMESPACE });
    const onError = (err: unknown) =>
      logger.error(
        `Redis cache error: ${err instanceof Error ? err.message : JSON.stringify(err)}`,
      );
    store.on('error', onError);
    keyv.on('error', onError);
    logger.log('Cache store: Redis (shared across instances)');
    return { stores: [keyv], ttl: CACHE_DEFAULT_TTL_MS };
  }

  logger.log(
    `Cache store: in-memory LRU (max ${MEMORY_CACHE_MAX_ENTRIES} entries, per instance)`,
  );
  return {
    stores: [
      createMemoryKeyv({
        ttl: CACHE_DEFAULT_TTL_MS,
        lruSize: MEMORY_CACHE_MAX_ENTRIES,
      }),
    ],
    ttl: CACHE_DEFAULT_TTL_MS,
  };
}
