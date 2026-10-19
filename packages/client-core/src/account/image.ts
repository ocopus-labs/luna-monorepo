import { m } from '@ocopus/i18n/messages';

/**
 * Profile photo preparation (PRD 01 AUTH-FR-23, Q18/Q70): the picked file is
 * checked before anything is sent, then re-encoded in the browser as a WebP
 * whose longest side is at most 1600 px. The server checks again (BE-CAT-02).
 */

export const PROFILE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const PROFILE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PROFILE_IMAGE_MAX_EDGE = 1600;

/** `null` when the file may be uploaded, otherwise the message for the field. */
export function validateImageFile(file: { type: string; size: number }): string | null {
  if (!(PROFILE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return m.account_cc_image_type();
  }
  if (file.size > PROFILE_IMAGE_MAX_BYTES) return m.account_cc_image_size();
  return null;
}

/** Scale `width × height` down so the longest side is at most `maxEdge` (never up). */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number = PROFILE_IMAGE_MAX_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge || longest <= 0) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Re-encode an image as WebP within `maxEdge` (browser only). */
export async function compressToWebp(
  file: Blob,
  maxEdge: number = PROFILE_IMAGE_MAX_EDGE,
  quality = 0.86,
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    if (!blob) throw new Error('Could not encode the image');
    return blob;
  } finally {
    bitmap.close();
  }
}
