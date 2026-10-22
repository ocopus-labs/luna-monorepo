import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import {
  GUEST_NOTIFY_MATRIX,
  GUEST_NOTIFY_TYPES,
  type GuestNotifyChannel,
  type GuestNotifyType,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
  type StorageKeyDef,
} from '../storage/registry';

/**
 * Guest notifications (consumer-pages-plan v2 §10, CX10): the tracker's
 * "Get updates on this order", the account's switches and push browsers.
 * The server never returns a push address; this browser keeps only the
 * subscription id and its scope (`STORAGE_KEYS.guestPush`).
 */

export type GuestPushConfig = Schema<'GuestPushConfigDto'>;
export type GuestPushSubscription = Schema<'GuestPushSubscriptionDto'>;
export type GuestNotifySettings = Schema<'GuestNotifySettingsDto'>;
export type GuestNotifyPrefsInput = Schema<'GuestNotifyPrefsDto'>;
export type GuestPushDevice = Schema<'GuestPushDeviceDto'>;

/** What `pushManager.subscribe()` gives back, as JSON. */
export interface BrowserPushSubscriptionJson {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export async function fetchGuestPushConfig(client: PolicyClient): Promise<GuestPushConfig> {
  return unwrap(client.api.GET('/api/v1/public/push/config'));
}

/** Turn updates on for this browser: one order (with its token) or the signed-in account. */
export async function subscribeGuestPush(
  client: PolicyClient,
  input: {
    readonly subscription: BrowserPushSubscriptionJson;
    readonly trackingToken?: string | null;
    readonly deviceLabel?: string;
    readonly locale?: string;
    /** A page load's refresh: never re-creates a row removed elsewhere (404 instead). */
    readonly refresh?: boolean;
  },
): Promise<GuestPushSubscription> {
  return unwrap(
    client.api.POST('/api/v1/public/push/subscribe', {
      body: {
        endpoint: input.subscription.endpoint,
        keys: { p256dh: input.subscription.keys.p256dh, auth: input.subscription.keys.auth },
        ...(input.trackingToken && { trackingToken: input.trackingToken }),
        ...(input.deviceLabel && { deviceLabel: input.deviceLabel.slice(0, 60) }),
        ...(input.locale && { locale: input.locale }),
        ...(input.refresh && { refresh: true }),
      },
    }),
  );
}

/** Turn them off. Already gone (404) counts as done. */
export async function removeGuestPush(
  client: PolicyClient,
  id: string,
  trackingToken?: string | null,
): Promise<void> {
  try {
    await unwrap(
      client.api.DELETE('/api/v1/public/push/{id}', {
        params: { path: { id }, query: trackingToken ? { trackingToken } : {} },
      }),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    throw err;
  }
}

export async function fetchMyNotifications(client: PolicyClient): Promise<GuestNotifySettings> {
  return unwrap(client.api.GET('/api/v1/customer-auth/me/notifications'));
}

export async function updateMyNotifications(
  client: PolicyClient,
  prefs: GuestNotifyPrefsInput,
): Promise<GuestNotifySettings> {
  return unwrap(client.api.PUT('/api/v1/customer-auth/me/notifications', { body: { prefs } }));
}

export async function removeMyPushDevice(client: PolicyClient, id: string): Promise<void> {
  try {
    await unwrap(client.api.DELETE('/api/v1/customer-auth/me/notifications/devices/{id}', { params: { path: { id } } }));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    throw err;
  }
}

/** The prefs with one switch flipped (only channels the type uses). */
export function withGuestNotifySwitch(
  prefs: GuestNotifyPrefsInput,
  type: GuestNotifyType,
  channel: GuestNotifyChannel,
  on: boolean,
): GuestNotifyPrefsInput {
  if (!GUEST_NOTIFY_MATRIX[type].includes(channel)) return prefs;
  const out = {} as Record<GuestNotifyType, Record<string, boolean>>;
  for (const t of GUEST_NOTIFY_TYPES) {
    out[t] = { ...(prefs[t] as Record<string, boolean>) };
  }
  out[type][channel] = on;
  return out as unknown as GuestNotifyPrefsInput;
}

// ─────────────────────── This browser's state ───────────────────────

export interface GuestPushLocal {
  readonly id: string;
  readonly scope: 'account' | 'order';
}

/** A link's key uses only the token's first characters (never the whole credential). */
const keyFor = (scopeKey: string): StorageKeyDef => ({
  ...STORAGE_KEYS.guestPush,
  name: `${STORAGE_KEYS.guestPush.name}:${scopeKey}`,
});

/** `order:<token prefix>` or `account`. */
export function guestPushScopeKey(trackingToken: string | null | undefined): string {
  return trackingToken ? `order:${trackingToken.slice(0, 10)}` : 'account';
}

export function guestPushLocal(areas: StorageAreas, scopeKey: string) {
  const def = keyFor(scopeKey);
  return {
    read: (): GuestPushLocal | null => {
      const v = readStored<GuestPushLocal>(areas, def);
      return v && typeof v.id === 'string' && (v.scope === 'account' || v.scope === 'order') ? v : null;
    },
    write: (v: GuestPushLocal): void => writeStored(areas, def, v),
    clear: (): void => removeStored(areas, def),
  };
}

/** A VAPID key (base64url) as the bytes `pushManager.subscribe` wants. */
export function vapidKeyBytes(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const b64 = (base64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
