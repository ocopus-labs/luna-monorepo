import {
  STORAGE_KEYS,
  browserStorage,
  readStored,
  removeStored,
  writeStored,
} from '@ocopus/client-core';
import { isAppMode, isDeviceMode, type AppMode, type DeviceMode } from '@ocopus/domain/browser';
import { IS_SPA } from '$lib/platform';

/**
 * What this install of the staff app is (NAT-04), kept on the device:
 *
 * - **Shared** (a till, kitchen screen or waiter phone a manager paired):
 *   the business it belongs to and its mode. The device row on the API is
 *   the source of truth; this copy is refreshed from the heartbeat, so the
 *   app can open the right screen before any network call.
 * - **Personal** (someone's own phone, which signs in instead of pairing):
 *   the mode that person chose and the business they last opened. The API
 *   keeps no mode for a personal device.
 *
 * Device-scoped storage (`device:` keys): it survives sign-out on purpose.
 * Modes exist only in the app build (the SPA); the web app has none.
 */

export interface DeviceBusiness {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
}

export interface SharedDeviceProfile {
  readonly deviceId: string;
  readonly name: string;
  readonly mode: DeviceMode;
  readonly business: DeviceBusiness;
}

export interface PersonalDeviceProfile {
  readonly userId: string;
  readonly mode: AppMode | null;
  readonly lastBusiness: DeviceBusiness | null;
}

function validBusiness(b: unknown): b is DeviceBusiness {
  const v = b as Record<string, unknown> | null;
  return (
    !!v &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.slug === 'string' &&
    typeof v.type === 'string'
  );
}

export function readShared(): SharedDeviceProfile | null {
  const v = readStored<SharedDeviceProfile>(browserStorage(), STORAGE_KEYS.deviceShared);
  if (!v || typeof v.deviceId !== 'string' || !isDeviceMode(v.mode) || !validBusiness(v.business)) {
    return null;
  }
  return v;
}

export function readPersonal(userId: string): PersonalDeviceProfile | null {
  const v = readStored<PersonalDeviceProfile>(browserStorage(), STORAGE_KEYS.devicePersonal);
  if (!v || v.userId !== userId) return null;
  return {
    userId,
    mode: isAppMode(v.mode) ? v.mode : null,
    lastBusiness: validBusiness(v.lastBusiness) ? v.lastBusiness : null,
  };
}

class DeviceProfileState {
  shared = $state<SharedDeviceProfile | null>(null);
  personal = $state<PersonalDeviceProfile | null>(null);
  #userId: string | null = null;
  #loaded = false;

  /** Read this device's profile for the signed-in user (once per user per page). */
  load(userId: string | null): void {
    if (this.#loaded && this.#userId === userId) return;
    this.#loaded = true;
    this.#userId = userId;
    this.shared = readShared();
    this.personal = userId ? readPersonal(userId) : null;
  }

  /** The mode this device opens in, or null (the web app, or not chosen yet). */
  get mode(): AppMode | null {
    if (!IS_SPA) return null;
    return this.shared?.mode ?? this.personal?.mode ?? null;
  }

  setShared(profile: SharedDeviceProfile | null): void {
    const areas = browserStorage();
    if (profile) writeStored(areas, STORAGE_KEYS.deviceShared, profile);
    else removeStored(areas, STORAGE_KEYS.deviceShared);
    this.shared = profile;
  }

  setPersonal(userId: string, patch: Partial<Omit<PersonalDeviceProfile, 'userId'>>): void {
    const next: PersonalDeviceProfile = {
      userId,
      mode: this.personal?.userId === userId ? this.personal.mode : null,
      lastBusiness: this.personal?.userId === userId ? this.personal.lastBusiness : null,
      ...patch,
    };
    writeStored(browserStorage(), STORAGE_KEYS.devicePersonal, next);
    this.#userId = userId;
    this.personal = next;
  }
}

/** The app's one device profile (a module singleton: one device per page). */
export const deviceProfile = new DeviceProfileState();
