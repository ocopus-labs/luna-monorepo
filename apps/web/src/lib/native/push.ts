import {
  PushNotifications,
  type ActionPerformed,
  type PushNotificationSchema,
  type Token,
} from '@capacitor/push-notifications';
import {
  browserStorage,
  createNativePushRegistration,
  deletePushSubscription,
  fetchPushConfig,
  storageNativePushStore,
  storagePromptMemory,
  updatePushBusinessPrefs,
  upsertPushSubscription,
  type NativePushContext,
  type NativePushPlatform,
  type NativePushRegistration,
  type NativePushStatus,
  type PushConfig,
  type PushPermission,
} from '@ocopus/client-core';
import { toast } from '@ocopus/ui';
import { goto } from '$app/navigation';
import { publicEnv } from '$lib/env';
import { browserStaffClient } from '$lib/session/staff';
import { appInfo } from './capacitor';
import { nativePermission } from './permission-prompt.svelte';
import { foregroundPushAction, pushTapPath } from './push-routing';

/**
 * Native push in the Android app (NAT-02, native-apps-brief §6.6). Loaded
 * with a dynamic `import()` only inside the app, like `capacitor.ts`, so the
 * web build never ships `@capacitor/push-notifications`.
 *
 * - Android notification channels are created natively at process start
 *   (`NotificationChannels.kt`, the ids in `ANDROID_NOTIFICATION_CHANNELS`).
 * - Registration is client-core's state machine (`createNativePushRegistration`)
 *   over the plugin and the push endpoints: permission at a useful moment,
 *   token, `PUT /push/subscriptions`, the business turned on with role
 *   defaults; re-registered on token / app version / user change and daily;
 *   deleted on sign-out.
 * - A tap opens the notification's in-app path (checked by `pushTapPath`);
 *   the layouts then confirm the session and business membership.
 * - In the foreground Android shows nothing, so the app shows a toast with
 *   "Open" (skipped where the open screen already announces it).
 */

let registration: NativePushRegistration | null = null;
let lastContext: NativePushContext | null = null;
let currentBusinessId: string | null = null;

/** One `PushNotifications.register()` round trip resolves with the token event. */
let tokenWaiters: { resolve: (t: string) => void; reject: (e: Error) => void }[] = [];

function mapPermission(state: string): PushPermission {
  if (state === 'granted') return 'granted';
  if (state === 'denied') return 'denied';
  return 'prompt';
}

const platform: NativePushPlatform = {
  checkPermission: async () => mapPermission((await PushNotifications.checkPermissions()).receive),
  requestPermission: async () =>
    mapPermission((await PushNotifications.requestPermissions()).receive),
  getToken: () =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('push registration timed out')), 20_000);
      tokenWaiters.push({
        resolve: (t) => {
          clearTimeout(timer);
          resolve(t);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      PushNotifications.register().catch((e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    }),
};

/**
 * `GET /push/config` once per session (perf-plan §2.1.2): it says whether the
 * server can send to this channel, which doesn't change while the app runs.
 * A failure isn't kept (the next sync asks again); sign-out forgets it.
 */
let configMemo: Promise<PushConfig> | null = null;
function pushConfig(): Promise<PushConfig> {
  configMemo ??= fetchPushConfig(browserStaffClient()).catch((e: unknown) => {
    configMemo = null;
    throw e;
  });
  return configMemo;
}

/**
 * The registration's own ask (at a useful moment: the orders, POS, tables or
 * dashboard screens, never on first launch) goes through the explanation
 * screen first. "Not now" leaves Android's permission unasked, so it reads
 * `prompt` again and Account › Notifications can still turn alerts on.
 */
const promptingPlatform: NativePushPlatform = {
  ...platform,
  requestPermission: async () => {
    if ((await nativePermission('notifications')) === 'granted') return 'granted';
    return platform.checkPermission();
  },
};

function nativeRegistration(): NativePushRegistration {
  if (registration) return registration;
  const areas = browserStorage();
  const client = browserStaffClient();
  registration = createNativePushRegistration({
    channel: 'fcm',
    platform: promptingPlatform,
    backend: {
      config: pushConfig,
      register: (input) => upsertPushSubscription(client, input),
      // Role defaults: the server fills in what each event defaults to.
      enableBusiness: async (businessId, subscriptionId) => {
        await updatePushBusinessPrefs(client, businessId, subscriptionId, {
          enabled: true,
          events: {},
        });
      },
      unregister: (id) => deletePushSubscription(client, id),
    },
    store: storageNativePushStore(areas),
    prompts: storagePromptMemory(areas),
    devicePlatform: 'android',
    deviceLabel: async () => `${publicEnv().PUBLIC_APP_NAME} on ${(await appInfo()).model}`,
    appVersion: async () => (await appInfo()).version,
  });
  return registration;
}

function openPath(path: string | null): void {
  void goto(path ?? '/dashboard');
}

function onReceived(notification: PushNotificationSchema): void {
  const action = foregroundPushAction(notification, currentBusinessId);
  if (action.kind !== 'toast') return;
  toast.info(action.title, {
    description: action.body || undefined,
    duration: 8000,
    ...(action.path && {
      action: { label: 'Open', onClick: () => openPath(action.path) },
    }),
  });
}

let lastTapped = '';

function onTapped(action: ActionPerformed): void {
  // A cold-start tap can reach us twice (the launch intent and Capacitor's
  // own replay of it); open it once.
  const id = action.notification.id || JSON.stringify(action.notification.data ?? {});
  if (id === lastTapped) return;
  lastTapped = id;
  openPath(pushTapPath(action.notification.data));
}

/**
 * The push listeners, once per page load (from `startCapacitorShell`). The
 * four are added together (perf plan §2.6.12): at boot each was a bridge
 * round trip in a row. Capacitor keeps a launch tap until its listener is added, so
 * nothing is lost.
 */
let starting: Promise<void> | null = null;
export function startNativePush(): Promise<void> {
  starting ??= (async () => {
    await Promise.all([
      PushNotifications.addListener('pushNotificationActionPerformed', onTapped),
      PushNotifications.addListener('pushNotificationReceived', onReceived),
      PushNotifications.addListener('registration', (token: Token) => {
        const waiters = tokenWaiters;
        tokenWaiters = [];
        if (waiters.length) {
          for (const w of waiters) w.resolve(token.value);
        } else if (lastContext) {
          // The OS rotated the token on its own.
          void nativeRegistration().tokenChanged(token.value, lastContext);
        }
      }),
      PushNotifications.addListener('registrationError', (err) => {
        const waiters = tokenWaiters;
        tokenWaiters = [];
        for (const w of waiters) w.reject(new Error(err.error));
      }),
    ]);
    // The notification channels are created natively at process start, with
    // names in the device's language (apps/mobile NotificationChannels.kt,
    // the same ids as ANDROID_NOTIFICATION_CHANNELS).
  })();
  return starting;
}

/**
 * Keep this device registered for the signed-in user and the business on
 * screen (start, sign-in, business change, app resume). `prompt` asks for
 * permission if this device never asked (a useful moment, not first launch).
 */
export async function syncNativePush(ctx: NativePushContext): Promise<NativePushStatus> {
  lastContext = { userId: ctx.userId, businessId: ctx.businessId ?? null };
  currentBusinessId = ctx.businessId ?? null;
  await startNativePush();
  return nativeRegistration().sync(ctx);
}

/** Sign-out step 2b (pwa-brief §6.9): delete the server subscription, then forget it. */
export async function nativePushSignOut(): Promise<void> {
  lastContext = null;
  currentBusinessId = null;
  configMemo = null;
  await nativeRegistration().signOut();
  await PushNotifications.removeAllDeliveredNotifications().catch(() => undefined);
}

/** What Account › Notifications shows for this app install (PUSH-08). */
export interface NativePushSnapshot {
  status: NativePushStatus;
  /** This install's subscription, when registered for `userId`. */
  subscriptionId: string | null;
}

/**
 * The state of this install for the signed-in user, without prompting:
 * the server's channel, the OS permission and the stored registration.
 */
export async function nativePushSnapshot(userId: string): Promise<NativePushSnapshot> {
  await startNativePush();
  const config = await pushConfig();
  if (!config.enabled || !config.channels.fcm)
    return { status: 'unavailable', subscriptionId: null };
  const permission = await platform.checkPermission();
  if (permission !== 'granted') return { status: permission, subscriptionId: null };
  const state = await storageNativePushStore(browserStorage()).get();
  if (state && state.userId === userId) {
    return { status: 'registered', subscriptionId: state.subscriptionId };
  }
  // Granted but not registered yet: register now (no prompt needed).
  const status = await syncNativePush({ userId, businessId: null });
  const next = await storageNativePushStore(browserStorage()).get();
  return { status, subscriptionId: next?.userId === userId ? next.subscriptionId : null };
}

/**
 * "Turn on" from the screen: a tap is the useful moment, so ask the OS now
 * (Android shows its dialog unless the person already refused it twice),
 * then register and turn `businessId` on with role defaults.
 */
export async function nativePushTurnOn(
  userId: string,
  businessId: string | null,
): Promise<NativePushSnapshot> {
  await startNativePush();
  await storagePromptMemory(browserStorage()).markAsked();
  const permission = await platform.requestPermission();
  if (permission !== 'granted') return { status: permission, subscriptionId: null };
  const status = await syncNativePush({ userId, businessId });
  const state = await storageNativePushStore(browserStorage()).get();
  return { status, subscriptionId: state?.userId === userId ? state.subscriptionId : null };
}
