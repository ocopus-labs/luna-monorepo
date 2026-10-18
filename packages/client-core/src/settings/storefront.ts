import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Settings › Guest pages (GC1, guest-customization-plan §6.1): typed calls
 * over the generated contract. The server stores only normalised values
 * (canonical social URLs, cleaned text) and answers with the derived accent
 * tokens and warnings, so a screen shows what guests will see.
 */

export type StorefrontSettingsView = Schema<'StorefrontSettingsResponseDto'>;
export type StorefrontSettingsPatch = Schema<'UpdateStorefrontSettingsDto'>;

/** Query keys (`biz:<id>:…` so a business switch drops them). */
export const storefrontSettingsKeys = {
  settings: (businessId: string) => ['biz', businessId, 'storefront-settings'] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });

export function fetchStorefrontSettings(
  client: PolicyClient,
  businessId: string,
): Promise<StorefrontSettingsView> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/storefront/settings', biz(businessId)));
}

/** Send `expectedVersion` from the last read; a stale one is 409 SETTINGS_CONFLICT. */
export function saveStorefrontSettings(
  client: PolicyClient,
  businessId: string,
  body: StorefrontSettingsPatch,
): Promise<StorefrontSettingsView> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/storefront/settings', {
      ...biz(businessId),
      body,
    }),
  );
}

/** Re-encode a cover in the browser up to this long side (the server keeps 2400 px). */
export const STOREFRONT_COVER_MAX_EDGE = 2400;
/** Below this width a cover looks soft on large screens: the screen warns (never blocks). */
export const STOREFRONT_COVER_MIN_WIDTH = 1200;

/**
 * Upload a prepared cover for this business (`POST …/storefront/cover`, into
 * its own folder) and return the HTTPS URL to save as `cover.url`.
 */
export async function uploadStorefrontCover(
  client: PolicyClient,
  businessId: string,
  image: Blob,
): Promise<string> {
  const form = new FormData();
  form.append('file', image, image.type === 'image/webp' ? 'cover.webp' : 'cover');
  const result = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/storefront/cover', {
      ...biz(businessId),
      body: form as unknown as Schema<'StorefrontCoverUploadDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
  if (!result.url) throw new Error('The upload returned no URL');
  return result.url;
}
