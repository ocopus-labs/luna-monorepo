import { removeDevicePin, type PolicyClient } from '@ocopus/client-core';
import { appLock } from '$lib/device/app-lock.svelte';
import { readShared } from '$lib/device/profile.svelte';
import { devicePinsAvailable } from './pin-bridge';

/**
 * Sign-out on a shared device (OFF-02c, offline-write-brief §13.3): unless
 * the person chose to keep their PIN here, tell the server it's gone (while
 * the session can still authorise it), so the next grant drops them. The
 * native side removes the PIN itself when the token is cleared. Best effort,
 * 3 s at most: it must never hold sign-out up.
 */
export async function forgetDevicePinOnSignOut(client: PolicyClient): Promise<void> {
  if (!devicePinsAvailable()) return;
  const shared = readShared();
  if (!shared) return;
  const status = await appLock.refresh().catch(() => null);
  const mine = status?.users.find((u) => u.userId === status.sessionUser);
  if (!mine || mine.keep) return;
  await Promise.race([
    removeDevicePin(client, shared.deviceId).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 3_000)),
  ]);
}
