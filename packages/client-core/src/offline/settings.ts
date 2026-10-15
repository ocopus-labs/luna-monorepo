import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Settings › Offline (OFF-02b API, OFF-02c page): whether this business's
 * shared devices may keep selling without the internet, for how long (the
 * grant window, 24 h – 5 days) and within which caps. MANAGER+ read (they
 * work within the caps); owners write. Saved with the section version
 * (409 `SETTINGS_CONFLICT`).
 */
export type OfflineSettingsView = Schema<'OfflineSettingsResponseDto'>;
export type UpdateOfflineSettingsInput = Schema<'UpdateOfflineSettingsDto'>;

export const offlineSettingsKeys = {
  settings: (businessId: string) => ['biz', businessId, 'offline', 'settings'] as const,
};

export async function fetchOfflineSettings(
  client: PolicyClient,
  businessId: string,
): Promise<OfflineSettingsView> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/offline/settings', {
      params: { path: { businessId } },
    }),
  );
}

export async function saveOfflineSettings(
  client: PolicyClient,
  businessId: string,
  body: UpdateOfflineSettingsInput,
): Promise<OfflineSettingsView> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/offline/settings', {
      params: { path: { businessId } },
      body,
    }),
  );
}
