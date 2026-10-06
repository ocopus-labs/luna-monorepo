import { Logger } from '@nestjs/common';
import KeyvRedis from '@keyv/redis';
import { Keyv } from 'keyv';
import {
  createCacheOptions,
  CACHE_NAMESPACE,
  MEMORY_CACHE_MAX_ENTRIES,
} from './cache-options';

const configWith = (env: Record<string, string | undefined>) => ({
  get: <T>(key: string) => env[key] as T,
});

describe('createCacheOptions (INF-03)', () => {
  beforeAll(() =>
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
  );
  afterAll(() => jest.restoreAllMocks());

  it('uses the v7 `stores` key with a Redis-backed Keyv when REDIS_URL is set', async () => {
    const options = createCacheOptions(
      configWith({ REDIS_URL: 'redis://localhost:6390' }),
    );

    expect(options).not.toHaveProperty('store');
    const [keyv] = options.stores as Keyv[];
    expect(keyv).toBeInstanceOf(Keyv);
    expect(keyv.store).toBeInstanceOf(KeyvRedis);
    expect(keyv.namespace).toBe(CACHE_NAMESPACE);
    await keyv.disconnect().catch(() => undefined);
  });

  it('falls back to a bounded in-memory LRU without Redis', async () => {
    const options = createCacheOptions(configWith({}));
    const [keyv] = options.stores as Keyv[];

    expect(keyv.store).not.toBeInstanceOf(KeyvRedis);
    for (let i = 0; i < MEMORY_CACHE_MAX_ENTRIES + 50; i++) {
      await keyv.set(`k${i}`, i);
    }
    // The oldest entries were evicted; the newest survive.
    expect(await keyv.get('k0')).toBeUndefined();
    expect(await keyv.get(`k${MEMORY_CACHE_MAX_ENTRIES + 49}`)).toBe(
      MEMORY_CACHE_MAX_ENTRIES + 49,
    );
  });
});
