import { isManagerRole } from '@ocopus/client-core';
import { readShared } from '$lib/device/profile.svelte';
import { bearerTransport } from '$lib/session/transport';
import { pinBridgeRuntime } from './pin-bridge';

/**
 * Which device may sell offline for a business here, and as what
 * (offline-write-brief §2.1):
 *
 * - **shared**: a till, KDS or captain phone paired to this business (OFF-02c);
 * - **personal** (OFF-04b, user decision 2026-10-16): the signed-in person's
 *   own device, when their role in this business is MANAGER+. The grant
 *   lists only them. A STAFF member's own device stays read-only offline.
 *
 * App builds only (W11): the Windows and Android apps, or the SPA built for
 * the Playwright suite with the PIN-bridge test double. Never the browser,
 * never the PWA.
 */

export interface OfflineDevice {
  readonly deviceId: string;
  readonly kind: 'shared' | 'personal';
}

class OfflineDeviceState {
  /** This install's registered personal device id (null before enrolment, or shared). */
  personalId = $state<string | null>(null);
  #loading: Promise<void> | null = null;

  /** Read the device id the bearer transport registered (once per page). */
  load(): Promise<void> {
    if (this.personalId || pinBridgeRuntime() === null) return Promise.resolve();
    this.#loading ??= (async () => {
      const id = await bearerTransport()
        ?.deviceId()
        .catch(() => null);
      this.personalId = id ?? null;
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  /** The device that may sell offline for this business and role, or null. */
  for(businessId: string, role: string | null | undefined): OfflineDevice | null {
    if (pinBridgeRuntime() === null) return null;
    const shared = readShared();
    if (shared) {
      return shared.business.id === businessId ? { deviceId: shared.deviceId, kind: 'shared' } : null;
    }
    if (!this.personalId || !isManagerRole(role)) return null;
    return { deviceId: this.personalId, kind: 'personal' };
  }
}

export const offlineDevice = new OfflineDeviceState();
