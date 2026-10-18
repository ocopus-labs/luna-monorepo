import { m } from '@ocopus/i18n/messages';
import type { DeviceMode } from '@ocopus/domain/browser';

/**
 * Kiosk rules for a shared device (NAT-06, native-apps-brief §2.1 and §4.6).
 * Pure, so they're unit-tested; the native side is `kiosk.svelte.ts`.
 *
 * - A **kitchen screen** keeps the screen on and locks to the app by default.
 * - A **counter** keeps the screen on; the lock is opt-in (brief §2.1:
 *   "Optional (lock task)").
 * - A **waiter phone** (captain) is a phone in someone's pocket: no kiosk.
 * - A personal phone never has one.
 */

const KEEP_AWAKE: ReadonlySet<DeviceMode> = new Set(['kitchen', 'counter']);
const LOCK_BY_DEFAULT: ReadonlySet<DeviceMode> = new Set(['kitchen']);

/** Modes that offer kiosk behaviour (keep awake, lock, start on boot). */
export function isKioskMode(mode: DeviceMode | null | undefined): mode is DeviceMode {
  return !!mode && KEEP_AWAKE.has(mode);
}

export interface KioskDevice {
  readonly deviceId: string;
  readonly mode: DeviceMode;
}

export interface KioskLockPreference {
  readonly deviceId: string;
  readonly enabled: boolean;
}

export interface KioskPlan {
  readonly keepAwake: boolean;
  /** This device should be pinned / locked to the app. */
  readonly lock: boolean;
}

/**
 * What this device should do. The stored preference counts only for the
 * device it was set on, so a re-paired device starts from its mode's default.
 */
export function kioskPlan(
  device: KioskDevice | null,
  preference: KioskLockPreference | null,
): KioskPlan {
  if (!device || !isKioskMode(device.mode)) return { keepAwake: false, lock: false };
  const own = preference?.deviceId === device.deviceId ? preference : null;
  return { keepAwake: true, lock: own ? own.enabled : LOCK_BY_DEFAULT.has(device.mode) };
}

export type LockTaskMode = 'none' | 'pinned' | 'locked';

/**
 * Whether to call `startLockTask` now. As device owner it's silent, so it's
 * always re-applied (after a reboot, a reload, the app coming back). On an
 * ordinary device Android asks "pin this app?" every time, so the app asks
 * once per launch by itself; after that the person pins it from This device.
 */
export function shouldStartLock(input: {
  plan: KioskPlan;
  mode: LockTaskMode;
  deviceOwner: boolean;
  askedThisLaunch: boolean;
}): boolean {
  if (!input.plan.lock || input.mode !== 'none') return false;
  return input.deviceOwner || !input.askedThisLaunch;
}

/**
 * What the status line says about the lock. `desktop`: the Windows app,
 * whose kiosk is the app full screen and on top with closing blocked
 * (TAURI-04); real lockdown there is Windows Assigned Access.
 */
export function lockSummary(
  mode: LockTaskMode,
  deviceOwner: boolean,
  desktop = false,
): { title: string; body: string } {
  if (desktop) {
    return mode === 'none'
      ? {
          title: m.device_kiosk_not_locked(),
          body: m.device_kiosk_desktop_unlocked_body(),
        }
      : {
          title: m.device_kiosk_locked(),
          body: m.device_kiosk_desktop_locked_body(),
        };
  }
  if (mode === 'locked') {
    return {
      title: m.device_kiosk_locked(),
      body: m.device_kiosk_locked_body(),
    };
  }
  if (mode === 'pinned') {
    return {
      title: m.device_kiosk_pinned(),
      body: m.device_kiosk_pinned_body(),
    };
  }
  return {
    title: m.device_kiosk_not_locked(),
    body: deviceOwner ? m.device_kiosk_lock_hint() : m.device_kiosk_pin_hint(),
  };
}
