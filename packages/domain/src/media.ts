/**
 * Image delivery presets (read-layer-brief §7.2, READ-01). One frozen table,
 * read by the client URL builder (`client-core/media/cloudinary.ts`) and, when
 * eager derivatives land (D-R11b), by the API's upload. Each preset and DPR
 * maps to exactly one canonical Cloudinary transformation string: Cloudinary
 * bills `w_300,c_scale` and `c_scale,w_300` as two derivatives, and strict
 * transformations allow-list exact strings, so the strings never vary.
 *
 * Changing a string re-derives every image on first view (a new derivative
 * per image) and needs the strict-transformations allow-list updated first
 * (`tools/cloudinary/allow-presets.mjs`).
 */

export const IMAGE_PRESETS = [
  'thumb',
  'tile',
  'hero',
  'logo',
  'avatar',
  'print',
  'floor',
  'row',
  'cover',
  'coverWide',
  'og',
] as const;
export type ImagePreset = (typeof IMAGE_PRESETS)[number];
export type ImageDpr = 1 | 2;

export interface ImagePresetSpec {
  /** Delivered pixel size at 1x, width × height. */
  readonly w1: number;
  readonly h1: number;
  /** Delivered size at 2x; absent = one size only (print). */
  readonly w2?: number;
  readonly h2?: number;
  /** The transformation for a width (and height), canonical parameter order. */
  readonly transformation: (w: number, h: number) => string;
}

const FA = 'f_auto,q_auto';

export const IMAGE_PRESET_SPECS: Readonly<Record<ImagePreset, ImagePresetSpec>> = Object.freeze({
  /** List rows, POS thumbs, order lines: ≤ 64 CSS px square. */
  thumb: { w1: 64, h1: 64, w2: 128, h2: 128, transformation: (w, h) => `c_fill,g_auto,h_${h},w_${w}/${FA}` },
  /** POS tile frame and storefront rows: 4:3, ≤ 240 × 180 CSS px. */
  tile: { w1: 240, h1: 180, w2: 480, h2: 360, transformation: (w) => `ar_4:3,c_fill,g_auto,w_${w}/${FA}` },
  /** Storefront item sheet, modifier panel header: ≤ 320 CSS px square. */
  hero: { w1: 320, h1: 320, w2: 640, h2: 640, transformation: (w, h) => `c_fill,g_auto,h_${h},w_${w}/${FA}` },
  /** Business logos: padded, never cropped, alpha kept. */
  logo: {
    w1: 64,
    h1: 64,
    w2: 128,
    h2: 128,
    transformation: (w, h) => `c_pad,b_transparent,h_${h},w_${w}/${FA}`,
  },
  /** People: face-aware crop. */
  avatar: { w1: 64, h1: 64, w2: 128, h2: 128, transformation: (w, h) => `c_fill,g_face,h_${h},w_${w}/${FA}` },
  /** Receipts and table tents: grey PNG for thermal and print engines. */
  print: { w1: 256, h1: 256, transformation: () => 'c_fit,w_256/e_grayscale/f_png,q_auto' },
  /** Floor-plan backgrounds (uploads are limited to 2400 px, so 2x stops there). */
  floor: { w1: 1600, h1: 1600, w2: 2400, h2: 2400, transformation: (w) => `c_limit,w_${w}/${FA}` },
  /** Guest menu rows (QR and online ordering): a 112 CSS px square (perf-plan §2.6). */
  row: { w1: 112, h1: 112, w2: 224, h2: 224, transformation: (w, h) => `c_fill,g_auto,h_${h},w_${w}/${FA}` },
  /**
   * Guest page cover on phones (guest-customization-plan §4.7): 2:1, content-
   * aware crop. Uploads are limited to 2400 px (`storefront_cover`).
   */
  cover: { w1: 720, h1: 360, w2: 1440, h2: 720, transformation: (w) => `ar_2:1,c_fill,g_auto,w_${w}/${FA}` },
  /** The same cover from 1024 px up: a 4:1 band. */
  coverWide: { w1: 1280, h1: 320, w2: 2560, h2: 640, transformation: (w) => `ar_4:1,c_fill,g_auto,w_${w}/${FA}` },
  /** Share card (`og:image`): WhatsApp and Facebook previews want a JPEG. One size. */
  og: { w1: 1200, h1: 630, transformation: () => 'ar_1.91,c_fill,g_auto,w_1200/f_jpg,q_auto' },
});

/** The canonical transformation string for one preset at one DPR. */
export function imagePresetTransformation(preset: ImagePreset, dpr: ImageDpr = 1): string {
  const spec = IMAGE_PRESET_SPECS[preset];
  if (dpr === 2 && spec.w2 !== undefined && spec.h2 !== undefined) {
    return spec.transformation(spec.w2, spec.h2);
  }
  return spec.transformation(spec.w1, spec.h1);
}

/** Every string the strict-transformations allow-list must hold (brief D-R10). */
export function allImagePresetTransformations(): string[] {
  const out: string[] = [];
  for (const p of IMAGE_PRESETS) {
    out.push(imagePresetTransformation(p, 1));
    if (IMAGE_PRESET_SPECS[p].w2 !== undefined) out.push(imagePresetTransformation(p, 2));
  }
  return out;
}
