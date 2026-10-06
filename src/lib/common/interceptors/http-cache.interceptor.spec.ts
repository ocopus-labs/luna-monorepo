import { of, lastValueFrom, Observable } from 'rxjs';
import {
  HttpCacheInterceptor,
  buildHttpCacheKey,
  HTTP_CACHE_MAX_QUERY_PARAMS,
} from './http-cache.interceptor';

function setup(ttl: number | undefined = 60) {
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const reflector = { get: jest.fn(() => ttl) };
  const interceptor = new HttpCacheInterceptor(
    reflector as any,
    cacheManager as any,
  );

  const call = async (
    url: string,
    body: unknown = { ok: true },
    extra: Record<string, unknown> = {},
  ) => {
    const headers: Record<string, string> = {};
    const request = { method: 'GET', originalUrl: url, url, ...extra };
    const response = {
      setHeader: (k: string, v: string) => (headers[k] = v),
    };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
      getHandler: () => () => undefined,
    };
    const handler = { handle: jest.fn(() => of(body)) };
    const out$: Observable<unknown> = await interceptor.intercept(
      context as any,
      handler as any,
    );
    const data: unknown = await lastValueFrom(out$);
    // tap(async) — let the cache write settle.
    await new Promise((r) => setImmediate(r));
    return { data, headers, handler };
  };

  return { call, cacheManager, store };
}

describe('HttpCacheInterceptor', () => {
  it('marks responses private (never public) and varies on credentials', async () => {
    const { call } = setup(120);

    const miss = await call('/api/v1/business/b1/menu');
    const hit = await call('/api/v1/business/b1/menu');

    for (const { headers } of [miss, hit]) {
      expect(headers['Cache-Control']).toBe('private, max-age=120');
      expect(headers['Cache-Control']).not.toContain('public');
      expect(headers['Vary']).toBe('Cookie, Authorization');
    }
    expect(miss.headers['X-Cache']).toBe('MISS');
    expect(hit.headers['X-Cache']).toBe('HIT');
    expect(hit.handler.handle).not.toHaveBeenCalled();
  });

  it('serves reordered query params from the same entry', async () => {
    const { call, store } = setup();

    await call('/api/v1/x?b=2&a=1');
    const second = await call('/api/v1/x?a=1&b=2');

    expect(second.headers['X-Cache']).toBe('HIT');
    expect(store.size).toBe(1);
  });

  it('bypasses the cache for requests with too many query params', async () => {
    const { call, cacheManager } = setup();
    const qs = Array.from(
      { length: HTTP_CACHE_MAX_QUERY_PARAMS + 1 },
      (_, i) => `junk${i}=${i}`,
    ).join('&');

    const res = await call(`/api/v1/x?${qs}`);

    expect(cacheManager.get).not.toHaveBeenCalled();
    expect(cacheManager.set).not.toHaveBeenCalled();
    expect(res.headers['Cache-Control']).toBeUndefined();
    expect(res.handler.handle).toHaveBeenCalled();
  });

  it('bypasses the cache for over-long keys', async () => {
    const { call, cacheManager } = setup();

    await call(`/api/v1/x?q=${'a'.repeat(600)}`);

    expect(cacheManager.set).not.toHaveBeenCalled();
  });

  it('does not cache handlers without a TTL', async () => {
    const undecorated = setup(0);
    await undecorated.call('/api/v1/x');
    expect(undecorated.cacheManager.get).not.toHaveBeenCalled();
  });
});

describe('buildHttpCacheKey', () => {
  it('sorts params, drops empty values and keeps the path', () => {
    expect(buildHttpCacheKey({ originalUrl: '/p?z=1&a=&b=2&b=1' })).toBe(
      'http:-:/p?b=1&b=2&z=1',
    );
  });

  it('includes the caller business role', () => {
    const staff = buildHttpCacheKey({
      originalUrl: '/p',
      businessUser: { role: 'STAFF' },
    });
    const owner = buildHttpCacheKey({
      originalUrl: '/p',
      businessUser: { role: 'BUSINESS_OWNER' },
    });
    expect(staff).not.toBe(owner);
  });
});
