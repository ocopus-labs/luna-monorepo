/**
 * A ready-to-render image (read-layer-brief §7.2). The app builds it with
 * client-core's Cloudinary builder (`imageRef`); `packages/ui` only renders,
 * so it never imports client-core (PRD 00 §14). A plain string still works.
 */
export interface ImageSource {
  readonly src: string;
  /** `"<1x> 1x, <2x> 2x"`. */
  readonly srcset?: string;
  /** Intrinsic size at 1x, for `width` / `height`. */
  readonly width?: number;
  readonly height?: number;
  /**
   * Our own CORS-capable delivery URL: rendered with
   * `crossorigin="anonymous"` so a service worker can store it (an opaque
   * response is never stored, §7.3). False or absent for anything else, which
   * a CORS request could break.
   */
  readonly cacheable?: boolean;
  /** The untransformed URL, retried once when `src` fails (§7.5). */
  readonly original?: string;
}

export type ImageInput = string | ImageSource | null | undefined;

/** Normalise a string or source; empty → null (render the placeholder). */
export function toImageSource(input: ImageInput): ImageSource | null {
  if (!input) return null;
  if (typeof input === 'string') return { src: input };
  return input.src ? input : null;
}
