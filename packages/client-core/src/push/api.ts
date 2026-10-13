import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Push subscriptions and per-business alert preferences (pwa-brief §6.5
 * PUSH-03, native-apps-brief §6.2/§6.6). One API for every channel: the
 * browser registers `webpush`, the Android app `fcm`, the iOS app `apns`.
 * Shapes come straight from the contract; the server never returns an
 * endpoint, token or key.
 */

export type PushConfig = Schema<'PushConfigResponseDto'>;
export type PushDevice = Schema<'PushDeviceDto'>;
export type PushSubscriptionInput = Schema<'UpsertPushSubscriptionDto'>;
export type PushBusinessPrefs = Schema<'PushBusinessPrefsDto'>;
export type PushBusinessPrefsInput = Schema<'UpdatePushBusinessPrefsDto'>;

export const pushKeys = {
  config: () => ['push', 'config'] as const,
  devices: () => ['push', 'subscriptions'] as const,
  prefs: (businessId: string, subscriptionId: string) =>
    ['biz', businessId, 'push', subscriptionId] as const,
};

export async function fetchPushConfig(client: PolicyClient): Promise<PushConfig> {
  return unwrap(client.api.GET('/api/v1/push/config'));
}

/** Register or refresh this device (upsert by address; transfers from another user). */
export async function upsertPushSubscription(
  client: PolicyClient,
  input: PushSubscriptionInput,
): Promise<PushDevice> {
  return unwrap(client.api.PUT('/api/v1/push/subscriptions', { body: input }));
}

export async function fetchPushSubscriptions(client: PolicyClient): Promise<PushDevice[]> {
  return unwrap(client.api.GET('/api/v1/push/subscriptions'));
}

export async function renamePushSubscription(
  client: PolicyClient,
  id: string,
  deviceLabel: string,
): Promise<PushDevice> {
  return unwrap(
    client.api.PATCH('/api/v1/push/subscriptions/{id}', {
      params: { path: { id } },
      body: { deviceLabel },
    }),
  );
}

/** "Remove device" and the first step of sign-out (pwa-brief §6.9). */
export async function deletePushSubscription(client: PolicyClient, id: string): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/push/subscriptions/{id}', { params: { path: { id } } }),
  );
}

/** Sign-out when the id was lost but the endpoint or token is known. */
export async function deletePushSubscriptionByAddress(
  client: PolicyClient,
  address: { endpoint?: string; token?: string },
): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/push/subscriptions', { body: address }));
}

export async function sendTestPush(client: PolicyClient, id: string): Promise<{ queued: boolean }> {
  return unwrap(
    client.api.POST('/api/v1/push/subscriptions/{id}/test', { params: { path: { id } } }),
  );
}

export async function fetchPushBusinessPrefs(
  client: PolicyClient,
  businessId: string,
  subscriptionId: string,
): Promise<PushBusinessPrefs> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/push/subscriptions/{id}', {
      params: { path: { businessId, id: subscriptionId } },
    }),
  );
}

/** Turn a business on for this device (role defaults with `events: {}`), or change it. */
export async function updatePushBusinessPrefs(
  client: PolicyClient,
  businessId: string,
  subscriptionId: string,
  input: PushBusinessPrefsInput,
): Promise<PushBusinessPrefs> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/push/subscriptions/{id}', {
      params: { path: { businessId, id: subscriptionId } },
      body: input,
    }),
  );
}

export async function deletePushBusinessPrefs(
  client: PolicyClient,
  businessId: string,
  subscriptionId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/push/subscriptions/{id}', {
      params: { path: { businessId, id: subscriptionId } },
    }),
  );
}
