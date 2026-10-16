import {
  ApiError,
  browserStorage,
  clearUserStorage,
  createStaffClient,
  detectDevicePlatform,
  detectRuntime,
  deviceHeartbeat,
  registerDevice,
  setOwnDeviceMode,
  type DeviceSelf,
} from '@ocopus/client-core';
import { isDeviceMode, type DeviceMode, type DevicePlatform } from '@ocopus/domain/browser';
import { publicEnv } from '$lib/env';
import { browserStaffAuth } from '$lib/session/staff';
import { apiFetch, bearerTransport } from '$lib/session/transport';
import { deviceProfile, type SharedDeviceProfile } from './profile.svelte';

/**
 * The device side of pairing (TAURI-03 §5.1, NAT-04): redeem the code a
 * manager made in Settings › Devices, become that business's shared device,
 * and keep its mode in step with the device row.
 *
 * Only the app build pairs: it holds a device key and a bearer session
 * (`bearerTransport()`); the web app uses the browser's cookie and has
 * nothing to pair.
 */

/** A client with no sign-in redirect: pairing and the heartbeat need no session. */
function deviceClient() {
  return createStaffClient({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() });
}

export function canPairHere(): boolean {
  return bearerTransport() !== null;
}

async function nativeFacts(): Promise<{
  platform: DevicePlatform;
  name?: string;
  appVersion?: string;
}> {
  if (detectRuntime() === 'capacitor-android') {
    const info = await (await import('$lib/native/capacitor')).appInfo().catch(() => null);
    return {
      platform: 'android',
      name: info ? `${publicEnv().PUBLIC_APP_NAME} on ${info.model}`.slice(0, 60) : undefined,
      appVersion: info?.version,
    };
  }
  if (detectRuntime() === 'tauri') {
    const info = await (await import('$lib/native/tauri')).appInfo().catch(() => null);
    return {
      platform: 'windows',
      name: `${publicEnv().PUBLIC_APP_NAME} on Windows`,
      appVersion: info?.version,
    };
  }
  return { platform: detectDevicePlatform(navigator.userAgent) };
}

/**
 * End a session already on this device before it turns into a shared one: a
 * session belongs to the device it was made on, so it can't carry over.
 * Best effort, quiet: the user is about to sign in again.
 */
async function leaveCurrentSession(): Promise<void> {
  const transport = bearerTransport();
  if (!transport || !(await transport.hasSession())) return;
  if (detectRuntime() === 'capacitor-android') {
    await import('$lib/native/push').then((p) => p.nativePushSignOut()).catch(() => undefined);
  }
  await browserStaffAuth()
    .signOut()
    .catch(() => undefined);
  await transport.forgetSession();
  clearUserStorage(browserStorage());
}

export type PairFailure = 'invalid' | 'unavailable' | 'clock' | 'limit' | 'network';

export class PairError extends Error {
  constructor(
    readonly kind: PairFailure,
    message: string,
  ) {
    super(message);
  }
}

/** Redeem `code`; on success this device is the business's shared device, signed out. */
export async function pairThisDevice(code: string): Promise<SharedDeviceProfile> {
  const transport = bearerTransport();
  if (!transport) {
    throw new PairError('unavailable', 'Pairing works in the app. Open it on the device to pair.');
  }
  const proof = await transport.pairingProof(code);
  if (!proof) {
    throw new PairError('invalid', 'A code has 8 letters and numbers, like ABCD-EFGH.');
  }
  await leaveCurrentSession();
  const facts = await nativeFacts();
  let registered;
  try {
    registered = await registerDevice(deviceClient(), {
      code: proof.code,
      publicKey: proof.publicKey,
      keyAlgorithm: proof.keyAlgorithm,
      platform: facts.platform,
      timestamp: proof.timestamp,
      signature: proof.signature,
      ...(facts.name ? { name: facts.name } : {}),
      ...(facts.appVersion ? { appVersion: facts.appVersion.slice(0, 32) } : {}),
    });
  } catch (failure) {
    if (failure instanceof ApiError) {
      if (failure.code === 'PAIRING_CODE_INVALID') {
        throw new PairError(
          'invalid',
          'That code is wrong, expired or already used. Ask a manager for a new one.',
        );
      }
      if (failure.code === 'DEVICE_SIGNATURE_INVALID') {
        throw new PairError(
          'clock',
          'The device clock looks wrong. Set the date and time to automatic, then try again.',
        );
      }
      if (failure.code === 'DEVICE_LIMIT_REACHED') {
        throw new PairError(
          'limit',
          'This business has the most devices it can pair. A manager can remove one in Settings › Devices.',
        );
      }
      if (failure.status === 429) {
        throw new PairError('limit', 'Too many tries. Wait a minute, then try again.');
      }
    }
    throw new PairError(
      'network',
      "Couldn't reach the server. Check the connection and try again.",
    );
  }
  await transport.adoptPairedDevice(registered.device.id);
  const mode = isDeviceMode(registered.device.mode) ? registered.device.mode : 'counter';
  const profile: SharedDeviceProfile = {
    deviceId: registered.device.id,
    name: registered.device.name,
    mode,
    business: {
      id: registered.business.id,
      name: registered.business.name,
      slug: registered.business.slug,
      type: registered.business.type,
    },
  };
  deviceProfile.setShared(profile);
  return profile;
}

function applySelf(self: DeviceSelf): void {
  const shared = deviceProfile.shared;
  if (!shared || shared.deviceId !== self.id) return;
  if (!isDeviceMode(self.mode)) return;
  if (self.mode === shared.mode && self.name === shared.name) return;
  deviceProfile.setShared({ ...shared, mode: self.mode, name: self.name });
}

/** Change what this shared device opens as (the device's own settings, the step after pairing). */
export async function setSharedMode(mode: DeviceMode): Promise<void> {
  const shared = deviceProfile.shared;
  if (!shared) return;
  applySelf(await setOwnDeviceMode(deviceClient(), shared.deviceId, mode));
}

/**
 * OFF-06 (offline-write-brief §8.3): tell the API how many commands wait in
 * this till's outbox, so the drawer close screen can say "Till A may hold
 * offline sales". Best effort: a failure is retried with the next change.
 */
export async function reportOutboxPending(count: number): Promise<boolean> {
  const shared = deviceProfile.shared;
  if (!shared || !bearerTransport()) return false;
  try {
    applySelf(await deviceHeartbeat(deviceClient(), shared.deviceId, undefined, count));
    return true;
  } catch {
    return false;
  }
}

let beat: Promise<void> | null = null;

/**
 * Once per page load on a shared device: tell the API it's alive and pick
 * up a mode a manager changed in Settings › Devices. A removed device loses
 * its pairing here (the transport already dropped its id and key).
 */
export function syncSharedDevice(): Promise<void> {
  beat ??= (async () => {
    const shared = deviceProfile.shared;
    if (!shared || !bearerTransport()) return;
    try {
      applySelf(await deviceHeartbeat(deviceClient(), shared.deviceId));
    } catch (failure) {
      if (
        failure instanceof ApiError &&
        (failure.code === 'DEVICE_REVOKED' || failure.code === 'DEVICE_SIGNATURE_INVALID')
      ) {
        deviceProfile.setShared(null);
      }
    }
  })();
  return beat;
}
