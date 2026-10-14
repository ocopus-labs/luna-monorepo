import {
  IMAGE_ACCEPT_FALLBACK,
  IMAGE_CACHE_MAX_BYTES,
  IMAGE_CACHE_NAME,
  cachedImageKey,
  createIdbAdapter,
  jsonEntry,
  mayStoreImage,
  needsRevalidation,
  readJsonEntry,
  unreferencedImages,
  type ImageRefKind,
  type ImageRefSet,
  type Namespace,
  type StorageAdapter,
} from '@ocopus/client-core';

/**
 * The service worker's image cache (read-layer-brief §7.3, §7.4, §4.9,
 * READ-05): the worker-side half, with Cache Storage, `fetch` and the index
 * store injected so it runs under unit tests. `src/service-worker.ts` only
 * wires it to `fetch` and `message` events.
 *
 * - Cache first for our cloud's preset photos; a background revalidation
 *   only past the response's `max-age` (versioned Cloudinary URLs are
 *   `immutable, max-age=2592000`, so in practice never).
 * - Stored only as a CORS 200 image ≤ 1 MB (opaque responses count ~7 MB of
 *   quota each and are never kept).
 * - Matched with `ignoreVary` (Cloudinary varies on `Accept`, and a prefetch
 *   with another `Accept` would otherwise never match).
 * - No size or count cap (D-R14): photos no current reference set names are
 *   deleted (`IMAGE_REFS`); a full quota prunes and retries once, else the
 *   image just isn't kept (it was already shown from the network).
 * - Prefetch fetches what isn't cached yet, two at a time, with the `Accept`
 *   of the first real image request (CORS-safelisted: no preflight).
 */

export interface CacheLike {
  match(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined>;
  put(request: RequestInfo | URL, response: Response): Promise<void>;
  delete(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<boolean>;
  keys(): Promise<readonly Request[]>;
}

export interface CachesLike {
  open(name: string): Promise<CacheLike>;
  delete(name: string): Promise<boolean>;
}

export interface ImageCacheDeps {
  readonly cloud: string | null;
  readonly caches: CachesLike;
  readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** The reference index; defaults to the local store's IndexedDB (device scope). */
  readonly index?: StorageAdapter;
  readonly now?: () => number;
}

export interface PrefetchResult {
  readonly fetched: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface ImageCache {
  respond(request: Request, waitUntil: (p: Promise<unknown>) => void): Promise<Response>;
  setRefs(message: unknown): Promise<void>;
  prefetch(urls: readonly string[]): Promise<PrefetchResult>;
  prune(): Promise<number>;
  clearIndex(): Promise<void>;
}

const INDEX: Namespace = { scope: 'device', area: 'img-index' };
const REFS_PREFIX = 'refs:';
const ACCEPT_KEY = 'accept';
const INDEX_BUSTER = 'img-index-v1';
const INDEX_MAX_AGE = 365 * 24 * 3_600_000;
const KINDS: readonly ImageRefKind[] = ['menu', 'logo', 'floor'];
const PREFETCH_CONCURRENCY = 2;

function isQuota(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === 'QuotaExceededError';
}

/** A reference set from the page, or null when it isn't one. */
export function parseRefsMessage(message: unknown, now: number): ImageRefSet | null {
  const m = message as { ns?: unknown; kind?: unknown; tails?: unknown } | null;
  if (!m || typeof m.ns !== 'string' || !m.ns || m.ns.length > 200) return null;
  if (!KINDS.includes(m.kind as ImageRefKind) || !Array.isArray(m.tails)) return null;
  const tails = m.tails.filter((t): t is string => typeof t === 'string' && t.length < 400);
  return { ns: m.ns, kind: m.kind as ImageRefKind, tails, at: now };
}

export function createImageCache(deps: ImageCacheDeps): ImageCache {
  const now = deps.now ?? Date.now;
  let accept: string | null = null;
  let index: Promise<StorageAdapter | null> | null = null;

  const store = (): Promise<StorageAdapter | null> => {
    index ??= (async () => {
      const adapter = deps.index ?? createIdbAdapter();
      try {
        await adapter.open();
        return adapter;
      } catch {
        return null;
      }
    })();
    return index;
  };

  const open = () => deps.caches.open(IMAGE_CACHE_NAME);

  const rememberAccept = async (value: string | null) => {
    if (!value || accept) return;
    accept = value;
    const idx = await store();
    await idx
      ?.set(INDEX, ACCEPT_KEY, jsonEntry(value, { buster: INDEX_BUSTER, maxAgeMs: INDEX_MAX_AGE, now: now() }))
      .catch(() => undefined);
  };

  const acceptHeader = async (): Promise<string> => {
    if (accept) return accept;
    const idx = await store();
    const entry = await idx?.get(INDEX, ACCEPT_KEY).catch(() => undefined);
    accept = (entry && readJsonEntry<string>(entry)) || null;
    return accept ?? IMAGE_ACCEPT_FALLBACK;
  };

  const refSets = async (): Promise<ImageRefSet[]> => {
    const idx = await store();
    if (!idx) return [];
    const keys = (await idx.keys(INDEX, REFS_PREFIX)).filter((k) => k.startsWith(REFS_PREFIX));
    const entries = await idx.getMany(INDEX, keys);
    return entries.flatMap((e) => {
      const set = e ? readJsonEntry<ImageRefSet>(e) : undefined;
      return set ? [set] : [];
    });
  };

  const prune = async (): Promise<number> => {
    const sets = await refSets();
    // Nothing has reported yet (a fresh install): nothing to judge against.
    if (sets.length === 0) return 0;
    const cache = await open();
    const urls = (await cache.keys()).map((r) => r.url);
    const doomed = unreferencedImages(urls, sets, deps.cloud, now());
    await Promise.all(doomed.map((url) => cache.delete(url)));
    return doomed.length;
  };

  /** Keep a response if the rules allow; a full quota prunes and retries once. */
  const keep = async (url: string, response: Response): Promise<'stored' | 'skipped' | 'full'> => {
    if (
      !mayStoreImage({
        status: response.status,
        type: response.type,
        redirected: response.redirected,
        contentType: response.headers.get('content-type'),
        contentLength: response.headers.get('content-length'),
      })
    ) {
      return 'skipped';
    }
    const body = await response.arrayBuffer();
    if (body.byteLength === 0 || body.byteLength > IMAGE_CACHE_MAX_BYTES) return 'skipped';
    const copy = () =>
      new Response(body, { status: 200, statusText: response.statusText, headers: response.headers });
    const cache = await open();
    try {
      await cache.put(url, copy());
      return 'stored';
    } catch (error) {
      if (!isQuota(error)) return 'skipped';
    }
    await prune().catch(() => 0);
    try {
      await cache.put(url, copy());
      return 'stored';
    } catch {
      return 'full';
    }
  };

  return {
    async respond(request, waitUntil) {
      void rememberAccept(request.headers.get('accept'));
      let cache: CacheLike | null = null;
      try {
        cache = await open();
        const hit = await cache.match(request, { ignoreVary: true });
        if (hit) {
          if (needsRevalidation(hit.headers, now())) {
            waitUntil(
              deps
                .fetch(request.url, { mode: 'cors', credentials: 'omit', headers: { accept: await acceptHeader() } })
                .then((fresh) => keep(request.url, fresh))
                .catch(() => undefined),
            );
          }
          return hit;
        }
      } catch {
        // Cache Storage unavailable: just the network.
      }
      const response = await deps.fetch(request);
      if (cache) waitUntil(keep(request.url, response.clone()).catch(() => undefined));
      return response;
    },

    async setRefs(message) {
      const set = parseRefsMessage(message, now());
      if (!set || !deps.cloud) return;
      const idx = await store();
      if (!idx) return;
      try {
        await idx.set(
          INDEX,
          `${REFS_PREFIX}${set.ns}:${set.kind}`,
          jsonEntry(set, { buster: INDEX_BUSTER, maxAgeMs: INDEX_MAX_AGE, now: now() }),
        );
        await prune();
      } catch {
        // Pruning is housekeeping; the next refresh tries again.
      }
    },

    async prefetch(urls) {
      let fetched = 0;
      let skipped = 0;
      let failed = 0;
      if (!deps.cloud) return { fetched, skipped: urls.length, failed };
      const cache = await open();
      const queue = [...new Set(urls)].filter((u) => {
        const ok = cachedImageKey(u, deps.cloud) !== null;
        if (!ok) skipped += 1;
        return ok;
      });
      const headers = { accept: await acceptHeader() };
      let full = false;
      const worker = async () => {
        while (queue.length && !full) {
          const url = queue.shift()!;
          if (await cache.match(url, { ignoreVary: true })) {
            skipped += 1;
            continue;
          }
          try {
            const response = await deps.fetch(url, { mode: 'cors', credentials: 'omit', headers });
            const kept = await keep(url, response);
            if (kept === 'stored') fetched += 1;
            else if (kept === 'full') {
              // §7.4: the quota still has no room after pruning: stop this run.
              full = true;
              failed += 1;
            } else failed += 1;
          } catch {
            failed += 1;
          }
        }
      };
      await Promise.all(Array.from({ length: PREFETCH_CONCURRENCY }, worker));
      return { fetched, skipped: skipped + queue.length, failed };
    },

    prune,

    async clearIndex() {
      accept = null;
      const idx = await store();
      if (!idx) return;
      for (const key of await idx.keys(INDEX).catch(() => [] as string[])) {
        await idx.delete(INDEX, key).catch(() => undefined);
      }
    },
  };
}
