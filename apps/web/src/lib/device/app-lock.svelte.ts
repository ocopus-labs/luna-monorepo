import {
  offlinePinErrorCode,
  type OfflineClockStatus,
  type OfflinePinStatus,
} from '@ocopus/client-core';
import { devicePinsAvailable, loadPinBridge } from '$lib/offline/pin-bridge';

/**
 * Device PINs and the app lock (TAURI-04, evolved for OFF-02c,
 * offline-write-brief §6.5), in the Windows and Android apps.
 *
 * Everything that matters happens natively: each person's PIN is an
 * Argon2id hash in Windows Credential Manager / a Keystore-sealed store, it
 * is checked there, and while the app is locked (or someone other than the
 * signed-in person unlocked it offline) the native side refuses to hand the
 * session token to the page, so no API call can be made behind the lock
 * screen. Five wrong PINs lock that person's PIN for 15 minutes. This module
 * only mirrors that state for the UI; the PIN never stays in the page.
 */

export function appLockAvailable(): boolean {
  return typeof window !== 'undefined' && devicePinsAvailable();
}

export type UnlockOutcome =
  | { kind: 'unlocked' }
  | { kind: 'wrong'; remaining: number }
  | { kind: 'locked-out'; until: number }
  /** A second lockout: only an online sign-in with the password opens it again. */
  | { kind: 'needs-online' };

class AppLock {
  status = $state<OfflinePinStatus | null>(null);

  get available(): boolean {
    return this.status !== null;
  }

  get locked(): boolean {
    return this.status?.locked === true;
  }

  /** The signed-in person has a PIN on this device. */
  get hasPin(): boolean {
    return this.status?.set === true;
  }

  /** Who is using the app (unlocked with their PIN), or null. */
  get activeUser(): string | null {
    return this.status?.activeUser ?? null;
  }

  get clock(): OfflineClockStatus | null {
    return this.status?.clock ?? null;
  }

  async refresh(): Promise<OfflinePinStatus | null> {
    const bridge = await loadPinBridge();
    if (!bridge) return null;
    this.status = await bridge.status();
    return this.status;
  }

  /** After reading the session online: who the token belongs to. */
  async setSessionUser(userId: string): Promise<void> {
    const bridge = await loadPinBridge();
    if (!bridge) return;
    try {
      this.status = await bridge.setSessionUser(userId);
    } catch (error) {
      // Locked, or an offline user holds the app: the lock screen shows.
      if (offlinePinErrorCode(error) === 'UNKNOWN') throw error;
      await this.refresh();
    }
  }

  async setPin(userId: string, pin: string, keep: boolean): Promise<void> {
    const bridge = await loadPinBridge();
    if (!bridge) throw new Error('No device PINs in this app');
    this.status = await bridge.setPin(userId, pin, keep);
  }

  async clearPin(userId: string): Promise<void> {
    const bridge = await loadPinBridge();
    if (!bridge) return;
    this.status = await bridge.clearPin(userId);
  }

  async lockNow(): Promise<void> {
    const bridge = await loadPinBridge();
    if (!bridge) return;
    this.status = await bridge.lock();
  }

  async unlock(userId: string, pin: string): Promise<UnlockOutcome> {
    const bridge = await loadPinBridge();
    if (!bridge) throw new Error('No device PINs in this app');
    const result = await bridge.unlock(userId, pin);
    await this.refresh();
    if (result.unlocked) return { kind: 'unlocked' };
    if (result.needsOnline) return { kind: 'needs-online' };
    if (result.lockedUntil) return { kind: 'locked-out', until: result.lockedUntil };
    return { kind: 'wrong', remaining: result.remaining };
  }

  /**
   * OFF-07 (offline-write-brief §9): a manager's own device PIN, checked
   * natively, to approve someone else's action. The app stays unlocked as
   * the person using it. Wrong tries count toward that manager's 15-minute
   * lock exactly as at the lock screen.
   */
  async verifyApprover(userId: string, pin: string): Promise<UnlockOutcome> {
    const bridge = await loadPinBridge();
    if (!bridge) throw new Error('No device PINs in this app');
    const result = await bridge.verifyApprover(userId, pin);
    await this.refresh();
    if (result.verified) return { kind: 'unlocked' };
    if (result.needsOnline) return { kind: 'needs-online' };
    if (result.lockedUntil) return { kind: 'locked-out', until: result.lockedUntil };
    return { kind: 'wrong', remaining: result.remaining };
  }

  /** A clock tick, or a server contact (`serverMs` = the server's clock now). */
  async tickClock(serverMs?: number): Promise<OfflineClockStatus | null> {
    const bridge = await loadPinBridge();
    if (!bridge) return null;
    const clock = await bridge.clock(serverMs);
    if (this.status) this.status = { ...this.status, clock };
    return clock;
  }
}

export const appLock = new AppLock();
