import { describe, expect, it, vi } from 'vitest';
import { createMemoryAdapter } from '@ocopus/client-core';
import { imagePresetTransformation } from '@ocopus/domain/browser';
import { createImageCache, type CacheLike, type CachesLike } from './sw-image-cache';

const CLOUD = 'luna-test';
const url = (id: string, dpr: 1 | 2 = 1) =>
  `https://res.cloudinary.com/${CLOUD}/image/upload/${imagePresetTransformation('tile', dpr)}/v1/catalog-images/${id}.jpg`;

/** A Cache Storage stand-in keyed by URL (it ignores Vary, like `ignoreVary: true`). */
function fakeCaches(opts: { quotaAfter?: number } = {}) {
  const store = new Map<string, Response>();
  let puts = 0;
  const cache: CacheLike = {
    match: async (req) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      return store.get(key)?.clone();
    },
    put: async (req, res) => {
      puts += 1;
      if (opts.quotaAfter !== undefined && store.size >= opts.quotaAfter) {
        throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      }
      store.set(typeof req === 'string' ? req : req instanceof URL ? req.href : req.url, res);
    },
    delete: async (req) => store.delete(typeof req === 'string' ? req : (req as Request).url),
    keys: async () => [...store.keys()].map((k) => new Request(k)),
  };
  const caches: CachesLike = { open: async () => cache, delete: async () => true };
  return { caches, store, puts: () => puts };
}

function imageResponse(over: { type?: string; status?: number; size?: number; contentType?: string } = {}) {
  const body = new Uint8Array(over.size ?? 100);
  const res = new Response(body, {
    status: over.status ?? 200,
    headers: {
      'content-type': over.contentType ?? 'image/avif',
      'cache-control': 'private, no-transform, immutable, max-age=2592000',
      date: new Date().toUTCString(),
    },
  });
  // Node's Response is always `default`; a worker's cross-origin answer (and
  // its clones) is `cors` or `opaque`.
  const withType = (r: Response): Response => {
    Object.defineProperty(r, 'type', { value: over.type ?? 'cors' });
    const clone = r.clone.bind(r);
    Object.defineProperty(r, 'clone', { value: () => withType(clone()) });
    return r;
  };
  return withType(res);
}

const imgRequest = (u: string) => new Request(u, { headers: { accept: 'image/avif,image/webp' } });
const settle = async (promises: Promise<unknown>[]) => {
  await Promise.all(promises);
};

describe('service worker image cache (READ-05)', () => {
  it('serves a second request from the cache (no network) and stores only CORS images', async () => {
    const { caches, store } = fakeCaches();
    const fetch = vi.fn(async () => imageResponse());
    const images = createImageCache({ cloud: CLOUD, caches, fetch, index: createMemoryAdapter() });
    const pending: Promise<unknown>[] = [];
    await images.respond(imgRequest(url('a')), (p) => pending.push(p));
    await settle(pending);
    expect(store.has(url('a'))).toBe(true);
    const hit = await images.respond(imgRequest(url('a')), (p) => pending.push(p));
    expect(hit.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);

    // An opaque or failed answer is shown but never kept.
    const opaque = vi.fn(async () => imageResponse({ type: 'opaque' }));
    const other = createImageCache({ cloud: CLOUD, caches, fetch: opaque, index: createMemoryAdapter() });
    await other.respond(imgRequest(url('b')), (p) => pending.push(p));
    await settle(pending);
    expect(store.has(url('b'))).toBe(false);
  });

  it('prunes photos no reference set names any more, keeping every variant of a referenced one', async () => {
    const { caches, store } = fakeCaches();
    const fetch = vi.fn(async () => imageResponse());
    const images = createImageCache({ cloud: CLOUD, caches, fetch, index: createMemoryAdapter() });
    const pending: Promise<unknown>[] = [];
    for (const u of [url('a'), url('a', 2), url('old')]) await images.respond(imgRequest(u), (p) => pending.push(p));
    await settle(pending);
    expect(store.size).toBe(3);
    await images.setRefs({
      ns: 'u1|b1',
      kind: 'menu',
      tails: ['v1/catalog-images/a.jpg'],
    });
    expect([...store.keys()].sort()).toEqual([url('a'), url('a', 2)].sort());
    // A malformed message changes nothing.
    await images.setRefs({ ns: 'u1|b1', kind: 'secrets', tails: [] });
    expect(store.size).toBe(2);
  });

  it('prefetches what is not cached, with the Accept of a real image request', async () => {
    const { caches, store } = fakeCaches();
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => imageResponse());
    const images = createImageCache({ cloud: CLOUD, caches, fetch, index: createMemoryAdapter() });
    const pending: Promise<unknown>[] = [];
    await images.respond(imgRequest(url('a')), (p) => pending.push(p));
    await settle(pending);
    const result = await images.prefetch([url('a'), url('b'), url('c'), 'https://example.com/x.png']);
    expect(result).toEqual({ fetched: 2, skipped: 2, failed: 0 });
    expect(store.has(url('b')) && store.has(url('c'))).toBe(true);
    const init = fetch.mock.calls[1]![1] as RequestInit;
    expect(init).toMatchObject({ mode: 'cors', credentials: 'omit' });
    expect((init.headers as Record<string, string>).accept).toBe('image/avif,image/webp');
  });

  it('a full quota prunes, retries once, then stops the run without failing display', async () => {
    const { caches, store } = fakeCaches({ quotaAfter: 1 });
    const fetch = vi.fn(async () => imageResponse());
    const images = createImageCache({ cloud: CLOUD, caches, fetch, index: createMemoryAdapter() });
    const result = await images.prefetch([url('a'), url('b'), url('c'), url('d')]);
    expect(store.size).toBe(1);
    expect(result.fetched).toBe(1);
    expect(result.failed).toBeGreaterThanOrEqual(1);
    // Display still works from the network.
    const shown = await images.respond(imgRequest(url('z')), () => undefined);
    expect(shown.status).toBe(200);
  });

  it('sign-out clears the reference index', async () => {
    const index = createMemoryAdapter();
    const { caches } = fakeCaches();
    const images = createImageCache({ cloud: CLOUD, caches, fetch: async () => imageResponse(), index });
    await images.setRefs({ ns: 'u1|b1', kind: 'menu', tails: ['v1/catalog-images/a.jpg'] });
    expect(await index.keys({ scope: 'device', area: 'img-index' })).toHaveLength(1);
    await images.clearIndex();
    expect(await index.keys({ scope: 'device', area: 'img-index' })).toHaveLength(0);
  });

  it('does nothing without a configured cloud', async () => {
    const { caches, store } = fakeCaches();
    const images = createImageCache({ cloud: null, caches, fetch: async () => imageResponse(), index: createMemoryAdapter() });
    expect(await images.prefetch([url('a')])).toEqual({ fetched: 0, skipped: 1, failed: 0 });
    expect(store.size).toBe(0);
  });
});
