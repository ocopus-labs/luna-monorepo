import { imageRef, type ImagePreset, type ImageRef } from '@ocopus/client-core';
import { publicEnv } from '$lib/env';

/**
 * A stored image URL as the screen should load it (read-layer-brief §7.2,
 * READ-01): our cloud's photos get the named preset (resized, `f_auto,q_auto`,
 * 1x/2x `srcset`); anything else passes through. `null` → render the
 * placeholder. Pass the result to `Img`, `ItemTile` or `Avatar`.
 */
export function cloudImage(src: string | null | undefined, preset: ImagePreset): ImageRef | null {
  return imageRef(src, preset, { cloud: publicEnv().PUBLIC_CLOUDINARY_CLOUD_NAME });
}

/** Just the 1x URL, for surfaces that take a string (print, BarList rows). */
export function cloudImageSrc(src: string | null | undefined, preset: ImagePreset): string | null {
  return cloudImage(src, preset)?.src ?? null;
}

/**
 * The floor-plan background as the canvas loads it (`floor` preset, 2x when
 * the screen is dense). Rendering only: the stored URL is what gets saved.
 */
export function floorImageHref(url: string): string {
  const ref = cloudImage(url, 'floor');
  if (!ref) return url;
  const dense = typeof devicePixelRatio === 'number' && devicePixelRatio > 1.25;
  const x2 = ref.srcset?.split(', ')[1]?.replace(/ 2x$/, '');
  return dense && x2 ? x2 : ref.src;
}
