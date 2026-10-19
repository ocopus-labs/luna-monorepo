import {
  IMAGE_PRESET_SPECS,
  imagePresetTransformation,
  type ImageDpr,
  type ImagePreset,
} from '@ocopus/domain/browser';

export type { ImagePreset } from '@ocopus/domain/browser';

/**
 * A ready-to-render image (read-layer-brief §7.2, READ-01). `packages/ui`
 * components take this shape (they never import client-core), so the
 * builder runs in the app and the component only renders.
 */
export interface ImageRef {
  /** The 1x URL (or the original, passed through). */
  readonly src: string;
  /** `"<1x> 1x, <2x> 2x"` for presets with a 2x size; absent otherwise. */
  readonly srcset?: string;
  /** Intrinsic size at 1x, for `width`/`height` (no layout shift). */
  readonly width: number;
  readonly height: number;
  /**
   * True for our own cloud's versioned URLs: CORS-capable (Cloudinary sends
   * `Access-Control-Allow-Origin: *`), so `crossorigin="anonymous"` is safe
   * and a service worker may store the response (never opaque). False for
   * anything passed through untouched.
   */
  readonly cacheable: boolean;
  /**
   * The stored URL as uploaded. An `<img>` that fails on the transformed URL
   * retries this once (a strict-transformations miss shows the photo at full
   * size instead of the placeholder, brief §7.5).
   */
  readonly original: string;
}

const HOST = 'res.cloudinary.com';
/** `/<cloud>/image/upload/[<transformations>/]v<version>/<public_id>.<ext>` */
const PATH = /^\/([^/]+)\/image\/upload\/(.+)$/;
const VERSION = /^v\d+$/;

interface ParsedUrl {
  readonly cloud: string;
  /** `v<version>/<public_id>.<ext>` */
  readonly tail: string;
}

/**
 * Parse one of our delivery URLs; null for anything else (another host, a
 * data URI, an unversioned or malformed path). Existing transformations
 * before the version are dropped: the preset replaces them.
 */
export function parseCloudinaryUrl(src: string): ParsedUrl | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== HOST) return null;
  if (url.search || url.hash) return null;
  const m = PATH.exec(url.pathname);
  const cloud = m?.[1];
  const rest = m?.[2];
  if (!cloud || !rest) return null;
  const segments = rest.split('/');
  const at = segments.findIndex((s) => VERSION.test(s));
  // Versioned only: an unversioned URL may be overwritten in place, so it
  // can't be cached immutably (brief §7.1).
  if (at < 0 || at === segments.length - 1) return null;
  return { cloud, tail: segments.slice(at).join('/') };
}

/** One delivery URL for a preset at one DPR (canonical string, brief §7.2). */
export function cloudinaryUrl(parsed: ParsedUrl, preset: ImagePreset, dpr: ImageDpr = 1): string {
  return `https://${HOST}/${parsed.cloud}/image/upload/${imagePresetTransformation(preset, dpr)}/${parsed.tail}`;
}

export interface ImageRefOptions {
  /**
   * Our Cloudinary cloud (`PUBLIC_CLOUDINARY_CLOUD_NAME`). Only its URLs are
   * transformed; empty or absent = every URL passes through untouched.
   */
  readonly cloud?: string | null;
}

/**
 * The image to render for a stored URL and a preset. `null` src → `null`
 * (the caller renders its initial placeholder). Our cloud's versioned URLs
 * get the preset (1x `src`, 1x/2x `srcset`); anything else passes through
 * unchanged with `cacheable: false`.
 */
export function imageRef(
  src: string | null | undefined,
  preset: ImagePreset,
  opts: ImageRefOptions = {},
): ImageRef | null {
  if (!src) return null;
  const spec = IMAGE_PRESET_SPECS[preset];
  const passthrough: ImageRef = {
    src,
    width: spec.w1,
    height: spec.h1,
    cacheable: false,
    original: src,
  };
  const cloud = opts.cloud?.trim();
  if (!cloud) return passthrough;
  const parsed = parseCloudinaryUrl(src);
  if (!parsed || parsed.cloud !== cloud) return passthrough;
  const x1 = cloudinaryUrl(parsed, preset, 1);
  return {
    src: x1,
    srcset: spec.w2 === undefined ? undefined : `${x1} 1x, ${cloudinaryUrl(parsed, preset, 2)} 2x`,
    width: spec.w1,
    height: spec.h1,
    cacheable: true,
    original: src,
  };
}
