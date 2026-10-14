import {
  STORAGE_KEYS,
  browserStorage,
  floorImageSources,
  imageTails,
  menuImageSources,
  prefetchPlan,
  prefetchSkip,
  readStored,
  removeStored,
  writeStored,
  type ConnectionInfo,
  type ImageRefKind,
  type PrefetchSkip,
} from '@ocopus/client-core';
import type { QueryClient } from '@tanstack/svelte-query';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';
import { IMAGE_REFS, PREFETCH_DONE, PREFETCH_IMAGES } from './cache-policy';

/**
 * The page's half of the staff image cache (read-layer-brief §7.3/§7.4,
 * READ-05): after a menu, logo or floor-plan refresh it tells the service
 * worker which photos the data references (pruning, §4.9), and after a menu
 * fetch with a new revision it asks the worker to fetch the whole menu's
 * photos ahead of use, on fast unmetered links only, unless this device
 * turned "Save menu photos for offline use" off.
 *
 * The SPA (native shells) has no service worker: every call is a no-op
 * there (the WebView's HTTP cache keeps viewed photos; READ-10).
 */

const cloud = () => publicEnv().PUBLIC_CLOUDINARY_CLOUD_NAME?.trim() || null;

function worker(): ServiceWorker | null {
  if (!browser || typeof navigator === 'undefined') return null;
  return navigator.serviceWorker?.controller ?? null;
}

/** "Save menu photos for offline use" (device setting, on by default). */
export function photoPrefetchEnabled(): boolean {
  if (!browser) return false;
  return readStored<string>(browserStorage(), STORAGE_KEYS.photoPrefetch) !== 'off';
}

export function setPhotoPrefetch(on: boolean): void {
  const areas = browserStorage();
  if (on) removeStored(areas, STORAGE_KEYS.photoPrefetch);
  else writeStored(areas, STORAGE_KEYS.photoPrefetch, 'off');
}

/** Tell the worker what one namespace's current data references. */
export function postImageRefs(
  userId: string,
  businessId: string,
  kind: ImageRefKind,
  sources: readonly (string | null | undefined)[],
): void {
  const sw = worker();
  const name = cloud();
  if (!sw || !name) return;
  try {
    sw.postMessage({
      type: IMAGE_REFS,
      ns: `${userId}|${businessId}`,
      kind,
      tails: imageTails(sources, name),
    });
  } catch {
    // Pruning waits for the next refresh.
  }
}

/**
 * A business namespace was wiped (access lost, a 403, cleared by hand):
 * empty its reference sets so the photos only it referenced go (§4.9).
 */
export function forgetImageRefs(userId: string, businessId: string): void {
  for (const kind of ['menu', 'logo', 'floor'] as const) postImageRefs(userId, businessId, kind, []);
}

export interface PrefetchOutcome {
  readonly skip: PrefetchSkip | 'no-worker' | null;
  readonly urls: number;
  readonly fetched: number;
}

/** The first category by `sortOrder` in a raw menu (the till opens on it). */
function firstCategory(raw: unknown): string | null {
  const cats = (raw as { categories?: unknown } | null)?.categories;
  if (!Array.isArray(cats)) return null;
  const sorted = cats
    .filter((c): c is { id: string; sortOrder?: number; isActive?: boolean } => typeof c?.id === 'string')
    .filter((c) => c.isActive !== false)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  return sorted[0]?.id ?? null;
}

function tilePreset(): 'tile' | 'thumb' {
  return readStored<string>(browserStorage(), STORAGE_KEYS.posTileDensity) === 'compact' ? 'thumb' : 'tile';
}

/**
 * Prefetch a raw `GET …/menu` body's photos (§7.4). Resolves with what
 * happened; never throws and never shows anything.
 */
export async function prefetchMenuImages(raw: unknown, logo?: string | null): Promise<PrefetchOutcome> {
  const sw = worker();
  const name = cloud();
  if (!sw || !name) return { skip: 'no-worker', urls: 0, fetched: 0 };
  const connection = (navigator as Navigator & { connection?: ConnectionInfo }).connection ?? null;
  const skip = prefetchSkip({
    enabled: photoPrefetchEnabled(),
    connection,
    visible: document.visibilityState === 'visible',
  });
  // Without a connection API (Safari, Firefox) only what was viewed is kept.
  if (skip) return { skip, urls: 0, fetched: 0 };
  const items = (((raw as { items?: unknown } | null)?.items as unknown[]) ?? []).map((i) => ({
    image: typeof (i as { image?: unknown })?.image === 'string' ? ((i as { image: string }).image) : null,
    categoryId: typeof (i as { categoryId?: unknown })?.categoryId === 'string' ? (i as { categoryId: string }).categoryId : null,
  }));
  const urls = prefetchPlan({
    items,
    logo,
    cloud: name,
    preset: tilePreset(),
    dpr: (globalThis.devicePixelRatio ?? 1) > 1 ? 2 : 1,
    firstCategory: firstCategory(raw),
  });
  if (urls.length === 0) return { skip: null, urls: 0, fetched: 0 };
  const fetched = await new Promise<number>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(0), 120_000);
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      const data = event.data as { type?: string; fetched?: number } | null;
      resolve(data?.type === PREFETCH_DONE ? (data.fetched ?? 0) : 0);
    };
    try {
      sw.postMessage({ type: PREFETCH_IMAGES, urls }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(0);
    }
  });
  return { skip: null, urls: urls.length, fetched };
}

const lastPrefetched = new Map<string, number>();

/**
 * Watch the query cache for class-A reads that reference photos (the POS
 * menu, the floor plan): report their references, and prefetch the menu's
 * photos when its revision moved. Idempotent per client.
 */
let watching: QueryClient | null = null;
export function watchImageRefs(
  queryClient: QueryClient,
  userId: () => string | null,
  onPrefetch?: (outcome: PrefetchOutcome) => void,
): void {
  if (!browser || watching === queryClient) return;
  watching = queryClient;
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const key = event.query.queryKey;
    if (key[0] !== 'biz' || typeof key[1] !== 'string') return;
    const user = userId();
    if (!user) return;
    const businessId = key[1];
    const data = event.query.state.data;
    if (key.length === 3 && key[2] === 'menu') {
      postImageRefs(user, businessId, 'menu', menuImageSources(data));
      const revision = (data as { revision?: unknown } | null)?.revision;
      const rev = typeof revision === 'number' ? revision : -1;
      if (lastPrefetched.get(businessId) === rev) return;
      lastPrefetched.set(businessId, rev);
      void prefetchMenuImages(data).then((o) => onPrefetch?.(o));
      return;
    }
    if (key.length === 4 && key[2] === 'tables' && key[3] === 'floor-areas') {
      postImageRefs(user, businessId, 'floor', floorImageSources(data));
    }
  });
}
