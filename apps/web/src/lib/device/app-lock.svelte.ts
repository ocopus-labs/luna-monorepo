import { browserStorage, clearUserStorage, detectRuntime } from '@ocopus/client-core';
import { IS_SPA } from '$lib/platform';
import type { PinStatus } from '$lib/native/tauri';

/**
 * The device PIN lock in the desktop app (TAURI-04, tauri-offline-brief §3.3
 * step 7). Everything that matters happens in Rust: the PIN is an Argon2id
 * hash in Windows Credential Manager, it's checked there, and while the app
 * is locked the Rust side refuses to hand the session token to the page, so
 * no API call can be made behind the lock screen. Five wrong PINs end the
 * session on this device. This module only mirrors that state for the UI.
 *
 * The PIN never leaves the device and is never stored by the page.
 */

const native = () => import('$lib/native/tauri');

export function appLockAvailable(): boolean {
  return IS_SPA && typeof window !== 'undefined' && detectRuntime() === 'tauri';
}

export type UnlockOutcome =
  { kind: 'unlocked' } | { kind: 'wrong'; remaining: number } | { kind: 'signed-out' };

class AppLock {
  status = $state<PinStatus | null>(null);

  get available(): boolean {
    return this.status !== null;
  }

  get locked(): boolean {
    return this.status?.locked === true;
  }

  get hasPin(): boolean {
    return this.status?.set === true;
  }

  async refresh(): Promise<void> {
    if (!appLockAvailable()) return;
    this.status = await (await native()).pinApi.status();
  }

  async setPin(pin: string): Promise<void> {
    this.status = await (await native()).pinApi.set(pin);
  }

  async clearPin(): Promise<void> {
    this.status = await (await native()).pinApi.clear();
  }

  async lockNow(): Promise<void> {
    this.status = await (await native()).pinApi.lock();
  }

  async unlock(pin: string): Promise<UnlockOutcome> {
    const result = await (await native()).pinApi.unlock(pin);
    if (result.signedOut) {
      // The Rust side already removed the token and the PIN.
      clearUserStorage(browserStorage());
      return { kind: 'signed-out' };
    }
    if (!result.unlocked) {
      this.status = this.status ? { ...this.status, remaining: result.remaining } : this.status;
      return { kind: 'wrong', remaining: result.remaining };
    }
    this.status = this.status ? { ...this.status, locked: false } : this.status;
    return { kind: 'unlocked' };
  }
}

export const appLock = new AppLock();
