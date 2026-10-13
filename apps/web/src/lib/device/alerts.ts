import { detectRuntime, type NativePushStatus } from '@ocopus/client-core';
import { IS_SPA } from '$lib/platform';

/**
 * Notification permission "at a useful moment" (native-apps-brief §6.6,
 * NAT-04): the mode decides when (`promptOnNavigation` in `./mode`). These
 * are the explicit moments: Captain right after the first order is sent to
 * the kitchen, Owner home when the owner taps "Turn on alerts". The OS asks
 * at most once per device (client-core's prompt memory). Only in the
 * Android app; everywhere else they do nothing.
 */

function inAndroidApp(): boolean {
  return IS_SPA && detectRuntime() === 'capacitor-android';
}

export interface AlertsContext {
  userId: string;
  businessId: string;
}

/** Ask now (if this device never asked) and register. Null outside the app. */
export async function askForAlerts(ctx: AlertsContext): Promise<NativePushStatus | null> {
  if (!inAndroidApp()) return null;
  return import('$lib/native/push')
    .then((push) => push.syncNativePush({ ...ctx, prompt: true }))
    .catch(() => 'error' as const);
}

/** Where alerts stand on this device, without asking. Null outside the app. */
export async function alertsStatus(ctx: AlertsContext): Promise<NativePushStatus | null> {
  if (!inAndroidApp()) return null;
  return import('$lib/native/push')
    .then((push) => push.syncNativePush({ ...ctx, prompt: false }))
    .catch(() => 'error' as const);
}
