import {
  STORAGE_KEYS,
  browserStorage,
  deletePushSubscription,
  fetchPushConfig,
  fetchPushSubscriptions,
  readStored,
  removeStored,
  sendTestPush,
  updatePushBusinessPrefs,
  upsertPushSubscription,
  writeStored,
} from '@ocopus/client-core';
import { browserStaffClient } from '$lib/session/staff';
import { describePushDevice, type WebPushState } from './push-device';
import { createWebPush, type BrowserSubscription, type WebPush } from './push.svelte';
import { pwa } from './pwa.svelte';

/**
 * The app's one {@link WebPush} store, wired to the browser, the staff API
 * client and device storage (`device:web-push-state`). Lazy, so nothing runs
 * on the server or in the SPA build (the Android app uses `$lib/native/push`).
 */

let instance: WebPush | null = null;

/** Our worker's registration, waiting briefly while it installs. */
async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const now = await navigator.serviceWorker.getRegistration('/').catch(() => undefined);
  if (now?.active) return now;
  if (pwa.state !== 'registering' && pwa.state !== 'active') return null;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
}

async function uaModel(): Promise<string | null> {
  const data = (
    navigator as Navigator & {
      userAgentData?: { getHighEntropyValues(hints: string[]): Promise<{ model?: string }> };
    }
  ).userAgentData;
  if (!data) return null;
  return (await data.getHighEntropyValues(['model']).catch(() => ({ model: undefined }))).model ?? null;
}

export function webPush(): WebPush {
  if (instance) return instance;
  const client = browserStaffClient();
  const areas = browserStorage();
  instance = createWebPush({
    api: {
      config: () => fetchPushConfig(client),
      upsert: (input) => upsertPushSubscription(client, input),
      list: () => fetchPushSubscriptions(client),
      remove: async (id) => {
        try {
          await deletePushSubscription(client, id);
        } catch (error) {
          // Already gone (removed elsewhere, pruned): that's the goal.
          if ((error as { status?: number }).status !== 404) throw error;
        }
      },
      enableBusiness: async (businessId, subscriptionId) => {
        // Role defaults: the server fills in each event's default.
        await updatePushBusinessPrefs(client, businessId, subscriptionId, {
          enabled: true,
          events: {},
        });
      },
      test: async (id) => {
        await sendTestPush(client, id);
      },
    },
    browser: {
      pushApi: () =>
        typeof window !== 'undefined' &&
        'PushManager' in window &&
        'Notification' in window &&
        'serviceWorker' in navigator,
      permission: () => Notification.permission,
      requestPermission: () => Notification.requestPermission(),
      pushManager: async () => {
        const registration = await activeRegistration();
        if (!registration?.pushManager) return null;
        const manager = registration.pushManager;
        return {
          getSubscription: () =>
            manager.getSubscription() as Promise<BrowserSubscription | null>,
          subscribe: (options) =>
            manager.subscribe(options) as Promise<BrowserSubscription>,
        };
      },
      support: () => ({ installPlatform: pwa.platform, installed: pwa.installed }),
      describe: async () =>
        describePushDevice({
          userAgent: navigator.userAgent,
          maxTouchPoints: navigator.maxTouchPoints,
          standalone: pwa.installed,
          model: await uaModel(),
        }),
    },
    store: {
      get: () => readStored<WebPushState>(areas, STORAGE_KEYS.webPushState),
      set: (state) => writeStored(areas, STORAGE_KEYS.webPushState, state),
      clear: () => removeStored(areas, STORAGE_KEYS.webPushState),
    },
  });
  return instance;
}

/** Sign-out step 2b (pwa-brief §6.9); a no-op when alerts were never on here. */
export async function webPushSignOut(): Promise<void> {
  if (!readStored(browserStorage(), STORAGE_KEYS.webPushState)) return;
  await webPush().signOut();
}
