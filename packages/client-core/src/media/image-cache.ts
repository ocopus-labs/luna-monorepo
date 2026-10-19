import {
  IMAGE_PRESET_SPECS,
  allImagePresetTransformations,
  imagePresetTransformation,
  type ImageDpr,
  type ImagePreset,
} from '@ocopus/domain/browser';
import { cloudinaryUrl, parseCloudinaryUrl } from './cloudinary';

/**
 * The staff image cache's rules (read-layer-brief §7.3, §7.4, §4.9, READ-05),
 * shared by the page (references, prefetch plan) and the service worker
 * (what it may store, pruning). Pure, so they are unit-tested.
 */

/** The service worker's image cache. Not per deploy: images survive deploys. */
export const IMAGE_CACHE_NAME = 'ocopus-img-v1';

/**
 * Our Cloudinary folders a staff device may keep: menu photos and logos (the
 * same images the public storefront serves) and floor-plan backgrounds (the
 * business's own room photos, shown to its staff). Never `avatars` (staff
 * faces are personal data, §7.3). A business's photos leave with its
 * reference sets (access lost, sign-out).
 */
export const IMAGE_CACHE_FOLDERS = ['catalog-images', 'business-logos', 'floor-plans'] as const;

/** The presets whose URLs may be stored (every preset except `avatar`). */
const CACHEABLE_PRESETS: readonly ImagePreset[] = [
  'thumb',
  'tile',
  'hero',
  'logo',
  'print',
  'floor',
  'row',
];

const ALLOWED_TRANSFORMATIONS: ReadonlySet<string> = new Set(
  CACHEABLE_PRESETS.flatMap((p) =>
    IMAGE_PRESET_SPECS[p].w2 === undefined
      ? [imagePresetTransformation(p, 1)]
      : [imagePresetTransformation(p, 1), imagePresetTransformation(p, 2)],
  ),
);

/** Fallback `Accept` for a prefetch until a real image request was seen (§7.4). */
export const IMAGE_ACCEPT_FALLBACK = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';

/** Largest image the cache keeps (§7.3). */
export const IMAGE_CACHE_MAX_BYTES = 1024 * 1024;

const HOST = 'https://res.cloudinary.com';
const VERSION = /^v\d+$/;

export interface CachedImageKey {
  /** `v<version>/<folder>/<id>.<ext>`: the photo, whatever its preset. */
  readonly tail: string;
  /** The preset transformation string. */
  readonly transformation: string;
}

/**
 * Whether a request URL is one the image cache may hold, and its photo key:
 * our cloud only, a preset transformation from the frozen table (not
 * `avatar`), a version segment, one of {@link IMAGE_CACHE_FOLDERS}. Anything
 * else (another cloud, an original, a minted variant, an avatar) is null.
 */
export function cachedImageKey(url: string | URL, cloud: string | null | undefined): CachedImageKey | null {
  const name = cloud?.trim();
  if (!name) return null;
  let u: URL;
  try {
    u = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return null;
  }
  if (u.origin !== HOST || u.search || u.hash) return null;
  const prefix = `/${name}/image/upload/`;
  if (!u.pathname.startsWith(prefix)) return null;
  const segments = u.pathname.slice(prefix.length).split('/');
  const at = segments.findIndex((s) => VERSION.test(s));
  // A transformation, a version, a folder and a file at least.
  if (at < 1 || segments.length - at < 3) return null;
  const transformation = segments.slice(0, at).join('/');
  if (!ALLOWED_TRANSFORMATIONS.has(transformation)) return null;
  const folder = segments[at + 1]!;
  if (!(IMAGE_CACHE_FOLDERS as readonly string[]).includes(folder)) return null;
  return { tail: segments.slice(at).join('/'), transformation };
}

/**
 * The photo key of a stored (original) URL, for reference tracking: the
 * same `v<version>/<folder>/<id>.<ext>` the cached variants carry. Null for
 * another cloud, an avatar or anything unversioned.
 */
export function imageTail(src: string | null | undefined, cloud: string | null | undefined): string | null {
  const name = cloud?.trim();
  if (!src || !name) return null;
  const parsed = parseCloudinaryUrl(src);
  if (!parsed || parsed.cloud !== name) return null;
  const folder = parsed.tail.split('/')[1];
  return folder && (IMAGE_CACHE_FOLDERS as readonly string[]).includes(folder) ? parsed.tail : null;
}

/** The distinct photo keys among stored URLs (menu items, a logo, floor plans). */
export function imageTails(
  srcs: Iterable<string | null | undefined>,
  cloud: string | null | undefined,
): string[] {
  const out = new Set<string>();
  for (const src of srcs) {
    const t = imageTail(src, cloud);
    if (t) out.add(t);
  }
  return [...out];
}

/** Stored image URLs in a raw `GET …/menu` body (items' `image`). */
export function menuImageSources(raw: unknown): string[] {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  for (const item of items) {
    const image = (item as { image?: unknown } | null)?.image;
    if (typeof image === 'string' && image) out.push(image);
  }
  return out;
}

/** Stored floor-plan backgrounds in a raw `GET …/floor-areas` body. */
export function floorImageSources(raw: unknown): string[] {
  const areas = (raw as { areas?: unknown } | null)?.areas;
  if (!Array.isArray(areas)) return [];
  const out: string[] = [];
  for (const area of areas) {
    const url = (area as { backgroundImageUrl?: unknown } | null)?.backgroundImageUrl;
    if (typeof url === 'string' && url) out.push(url);
  }
  return out;
}

/** What kind of data a reference set came from; one set per namespace and kind. */
export type ImageRefKind = 'menu' | 'logo' | 'floor';

/** A reference set the page posts after a refresh (`IMAGE_REFS`). */
export interface ImageRefSet {
  /** `<userId>|<businessId>`: ids only. */
  readonly ns: string;
  readonly kind: ImageRefKind;
  readonly tails: readonly string[];
  /** When it was posted (device clock). */
  readonly at: number;
}

/** Reference sets older than this are ignored (unopened namespaces, D-R14). */
export const IMAGE_REF_MAX_AGE_MS = 30 * 24 * 3_600_000;

/** Which kind of reference set speaks for a folder. */
const FOLDER_KIND: Readonly<Record<string, ImageRefKind>> = {
  'catalog-images': 'menu',
  'business-logos': 'logo',
  'floor-plans': 'floor',
};

/**
 * Cached request URLs no namespace references any more (§4.9): their photo
 * key isn't in any current reference set, or the URL isn't an allowed preset
 * variant at all (an old preset string, another cloud). A folder is only
 * judged once a set of its kind has reported (a logo report never prunes
 * menu photos whose menu hasn't reported yet). Never deletes anything a
 * fresh set references.
 */
export function unreferencedImages(
  cachedUrls: readonly string[],
  sets: readonly ImageRefSet[],
  cloud: string | null | undefined,
  now: number,
): string[] {
  const live = new Set<string>();
  const reported = new Set<ImageRefKind>();
  for (const s of sets) {
    // A stale set still says its kind reported; its photos just stop counting.
    reported.add(s.kind);
    if (now - s.at > IMAGE_REF_MAX_AGE_MS) continue;
    for (const t of s.tails) live.add(t);
  }
  return cachedUrls.filter((url) => {
    const key = cachedImageKey(url, cloud);
    if (!key) return true;
    const kind = FOLDER_KIND[key.tail.split('/')[1] ?? ''];
    if (!kind || !reported.has(kind)) return false;
    return !live.has(key.tail);
  });
}

/**
 * Whether a cached response should be revalidated in the background
 * (stale-while-revalidate by `max-age`, §7.3): only past its `max-age`
 * (Cloudinary sends `immutable, max-age=2592000` for versioned URLs, so in
 * practice never within 30 days). A response without a usable `Date` or
 * `max-age` is treated as fresh: the bytes of a versioned URL don't change.
 */
export function needsRevalidation(
  headers: { get(name: string): string | null },
  now: number,
): boolean {
  const date = Date.parse(headers.get('date') ?? '');
  const m = /max-age=(\d+)/.exec(headers.get('cache-control') ?? '');
  if (!Number.isFinite(date) || !m) return false;
  return now - date > Number(m[1]) * 1000;
}

/** Whether a network response to an image request may be stored (§7.3). */
export function mayStoreImage(res: {
  status: number;
  type: string;
  redirected: boolean;
  contentType: string | null;
  contentLength: string | null;
}): boolean {
  if (res.status !== 200 || res.type !== 'cors' || res.redirected) return false;
  if (!(res.contentType ?? '').startsWith('image/')) return false;
  const length = Number(res.contentLength);
  // Unknown length is allowed (chunked); the worker checks the body size.
  return res.contentLength === null || (Number.isFinite(length) && length <= IMAGE_CACHE_MAX_BYTES);
}

// ── Prefetch (§7.4) ─────────────────────────────────────────────────────

export interface ConnectionInfo {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
  readonly type?: string;
}

export type PrefetchSkip = 'off' | 'save-data' | 'slow' | 'cellular' | 'hidden' | 'unknown-connection';

/**
 * May the device prefetch menu photos now (§7.4)? Not with Save-Data, on
 * 2G/3G or cellular (where exposed), or while hidden. Safari and Firefox
 * expose no connection: they only fetch what was viewed (`unknown-connection`).
 */
export function prefetchSkip(opts: {
  enabled: boolean;
  connection: ConnectionInfo | null | undefined;
  visible: boolean;
}): PrefetchSkip | null {
  if (!opts.enabled) return 'off';
  if (!opts.visible) return 'hidden';
  const c = opts.connection;
  if (!c) return 'unknown-connection';
  if (c.saveData === true) return 'save-data';
  if (c.effectiveType && ['slow-2g', '2g', '3g'].includes(c.effectiveType)) return 'slow';
  if (c.type === 'cellular') return 'cellular';
  return null;
}

/**
 * The delivery URLs to prefetch for a menu: every photo at the till's preset
 * and the screen's DPR, the visible category first. No `hero` or `floor`.
 */
export function prefetchPlan(opts: {
  items: readonly { readonly image: string | null; readonly categoryId?: string | null }[];
  logo?: string | null;
  cloud: string | null | undefined;
  preset: 'tile' | 'thumb';
  dpr: ImageDpr;
  firstCategory?: string | null;
}): string[] {
  const cloud = opts.cloud?.trim();
  if (!cloud) return [];
  const first = opts.firstCategory ?? null;
  const ordered = [
    ...opts.items.filter((i) => first !== null && i.categoryId === first),
    ...opts.items.filter((i) => first === null || i.categoryId !== first),
  ];
  const out = new Set<string>();
  const add = (src: string | null | undefined, preset: ImagePreset) => {
    if (!imageTail(src, cloud)) return;
    const parsed = parseCloudinaryUrl(src!);
    if (parsed) out.add(cloudinaryUrl(parsed, preset, opts.dpr));
  };
  for (const item of ordered) add(item.image, opts.preset);
  add(opts.logo, 'logo');
  return [...out];
}

/** Every preset string the cache may hold (for tests and the allow-list check). */
export function cacheableTransformations(): string[] {
  return allImagePresetTransformations().filter((t) => ALLOWED_TRANSFORMATIONS.has(t));
}
