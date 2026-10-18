/** Image upload rules (BE-CAT-02, PRD 01 AUTH-FR-23, Q18/Q70). */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

export const IMAGE_PURPOSES = ['avatar', 'catalog', 'floor_plan'] as const;
export type ImagePurpose = (typeof IMAGE_PURPOSES)[number];

/** Cloudinary folder and the longest side kept, per purpose. */
export const IMAGE_PURPOSE_CONFIG: Record<
  ImagePurpose,
  { folder: string; maxDimension: number }
> = {
  avatar: { folder: 'avatars', maxDimension: 512 },
  catalog: { folder: 'catalog-images', maxDimension: 1600 },
  // A room photo or blueprint traced over on the floor plan editor.
  floor_plan: { folder: 'floor-plans', maxDimension: 2400 },
};

/**
 * The guest page cover (Settings › Guest pages, GC1). Not a generic purpose:
 * it is uploaded through the business-scoped `POST …/storefront/cover`, into
 * `storefront-covers/<businessId>` (`storefrontCoverFolder`), so a saved
 * cover always proves which business it belongs to.
 */
export const STOREFRONT_COVER_MAX_DIMENSION = 2400;
