import {
  OFFLINE_GRANT_REFRESH_MS,
  decodeOfflineGrant,
  type OfflineGrantClaims,
} from '@ocopus/domain/browser';
import {
  canWriteOffline,
  clearStoredGrant,
  clearStoredPricingKits,
  readStoredGrant,
  refreshOfflineGrant,
  verifyStoredGrant,
  type GrantRefresh,
  type OfflineWriteGate,
} from '@ocopus/client-core';
import { appLock } from '$lib/device/app-lock.svelte';
import { readShared } from '$lib/device/profile.svelte';
import { publicEnv } from '$lib/env';
import { localAdapter } from '$lib/local/store';
import { browserStaffClient } from '$lib/session/staff';
import { offlineDevice } from './device.svelte';
import { devicePinsAvailable } from './pin-bridge';

/**
 * Offline writes on this device (OFF-02c, offline-write-brief §6, §12.1):
 * the grant kept fresh while online, and `canWriteOffline` evaluated for the
 * open business so the shell can say whether the person at the till may
 * sell offline, until when, and why not.
 *
 * - Online, on a shared device in the app: the grant is fetched, verified
 *   and stored on every start and then hourly (§6.4, sliding). Each answer
 *   carries the server's clock, which re-anchors the native high-water mark.
 * - Every minute (and after an unlock, a lock or a refresh) the gate is
 *   evaluated again: the stored grant is re-verified with the high-water
 *   clock, so expiry and a clock set back are noticed while running.
 *
 * NOTE (OFF-02c): this is the gate only. Capturing a sale offline needs the
 * outbox (OFF-03a/b); until then the transport still refuses every write
 * while offline (`guardOfflineWrite`) and the screens keep their write
 * controls disabled. The banner says which state the device is in.
 */

const EVALUATE_EVERY_MS = 60_000;

class OfflineWrite {
  gate = $state<OfflineWriteGate | null>(null);
  /** The last grant refresh outcome (Settings › This device shows it). */
  lastRefresh = $state<GrantRefresh | null>(null);
  #businessId: string | null = null;
  #timers: ReturnType<typeof setInterval>[] = [];
  #lastGrantFetch = 0;
  #online = false;

  get businessId(): string | null {
    return this.#businessId;
  }

  /** The caller's role in the open business (OFF-04b: a personal device sells only for MANAGER+). */
  #role: string | null = null;

  /** Re-verify the stored grant and read the native lock and clock. */
  async evaluate(
    businessId = this.#businessId,
    role: string | null = businessId === this.#businessId ? this.#role : null,
  ): Promise<OfflineWriteGate | null> {
    if (!businessId) return null;
    const native = devicePinsAvailable();
    const shared = readShared();
    const pins = native ? await appLock.refresh().catch(() => null) : null;
    const store = await localAdapter();
    await offlineDevice.load();
    const device = offlineDevice.for(businessId, role);
    if (store && !shared && !device && role !== null && offlineDevice.personalId) {
      // A personal device whose person may not sell offline here (STAFF,
      // demoted): no grant for this business may stay (§13.3). Only on a
      // known role (an unknown one leaves it). Other businesses' grants on
      // the same phone are theirs.
      await clearStoredGrant(store, businessId).catch(() => undefined);
    } else if (store && !shared && !offlineDevice.personalId) {
      // Unpaired (or never shared, never enrolled): no grant may stay.
      await clearStoredGrant(store).catch(() => undefined);
      // The offline pricing kit goes with the grant (OFF-04).
      await clearStoredPricingKits(store).catch(() => undefined);
    }
    const stored = store && device ? await readStoredGrant(store, businessId) : null;
    const clock = pins?.clock ?? { highWater: Date.now(), skewMs: 0, back: false, now: Date.now() };
    const grant =
      stored && device
        ? await verifyStoredGrant(stored, {
            now: clock.now,
            deviceId: device.deviceId,
            businessId,
            pinnedKeys: publicEnv().PUBLIC_OFFLINE_GRANT_KEYS,
          })
        : null;
    const gate = canWriteOffline({
      native: native && !!pins,
      shared: device?.kind === 'shared',
      personal: device?.kind === 'personal',
      grant,
      clock,
      pins: pins ?? { activeUser: null, locked: false },
    });
    // Only the business the shell has open (a late answer for another, or
    // after the shell left, is dropped; other screens use the return value).
    if (businessId === this.#businessId) this.gate = gate;
    return gate;
  }

  /** Online: fetch, verify and keep this device's grant, then evaluate. */
  async refreshGrant(businessId = this.#businessId): Promise<GrantRefresh | null> {
    if (!businessId || !devicePinsAvailable()) return null;
    await offlineDevice.load();
    const device = offlineDevice.for(
      businessId,
      businessId === this.#businessId ? this.#role : null,
    );
    if (!device) return null;
    const store = await localAdapter();
    if (!store) return null;
    this.#lastGrantFetch = Date.now();
    const result = await refreshOfflineGrant({
      client: browserStaffClient(),
      store,
      deviceId: device.deviceId,
      businessId,
      personal: device.kind === 'personal',
      pinnedKeys: publicEnv().PUBLIC_OFFLINE_GRANT_KEYS,
      onServerTime: (ms) => void appLock.tickClock(ms).catch(() => undefined),
    }).catch((): GrantRefresh => ({ kind: 'unreachable' }));
    this.lastRefresh = result;
    await this.evaluate(businessId);
    return result;
  }

  /**
   * The open business changed (or the shell mounted). `online` = the server
   * answered; `role` = the caller's role there (a personal device sells
   * offline only for MANAGER+, OFF-04b).
   */
  start(businessId: string, online: boolean, role: string | null = null): void {
    const roleChanged = this.#role !== role;
    this.#role = role;
    if (this.#businessId === businessId && this.#timers.length && !roleChanged) {
      // Back online after an offline start: refresh the grant and the clock now.
      if (online && !this.#online) void this.refreshGrant(businessId);
      this.#online = online;
      return;
    }
    this.stop();
    this.#businessId = businessId;
    this.#online = online;
    this.gate = null;
    if (online) void this.refreshGrant(businessId);
    else void this.evaluate(businessId);
    this.#timers.push(
      setInterval(() => {
        void this.evaluate().catch(() => undefined);
        const due = Date.now() - this.#lastGrantFetch >= OFFLINE_GRANT_REFRESH_MS;
        if (due && navigator.onLine) void this.refreshGrant().catch(() => undefined);
      }, EVALUATE_EVERY_MS),
    );
  }

  stop(): void {
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
    this.#businessId = null;
  }
}

export const offlineWrite = new OfflineWrite();

/**
 * Display names for the lock screen: the people in this device's stored
 * grant. Names only (decoded, not trusted for anything): unlocking is the
 * native PIN check, and writing needs the verified grant (`canWriteOffline`).
 */
export async function grantPeople(): Promise<OfflineGrantClaims['staff']> {
  const shared = readShared();
  const store = await localAdapter();
  if (!shared || !store) return [];
  const stored = await readStoredGrant(store, shared.business.id).catch(() => null);
  return (stored && decodeOfflineGrant(stored.token)?.claims.staff) || [];
}
