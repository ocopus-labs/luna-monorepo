/**
 * Offline unlock rules shared by the device code (OFF-02c, offline-write-brief
 * §6.4, §6.5): the device PIN's shape and lockout, and the clock high-water
 * mark that stops a device whose clock went backwards from writing offline.
 *
 * The PIN hash and the high-water mark live in native code (Rust in the
 * desktop app, Kotlin in the Android app); these are the same rules written
 * once so the web code, the tests and both native sides agree on them. The
 * native sides mirror {@link advanceOfflineClock} / {@link observeServerTime}
 * line for line (`apps/desktop/src-tauri/src/session.rs`,
 * `packages/capacitor-device/.../OfflineVault.kt`).
 *
 * Pure: no DOM, no Node.
 */

import { isWeakPin } from './team';

/** A device PIN is exactly 6 digits (4 is too weak for an offline hash, §6.5). */
export const OFFLINE_PIN_LENGTH = 6;
export const OFFLINE_PIN_PATTERN = /^\d{6}$/;

/** Wrong PINs in a row before that person's PIN is locked (§6.5, §18.1 item 9). */
export const OFFLINE_PIN_MAX_ATTEMPTS = 5;

/** How long a PIN stays locked after {@link OFFLINE_PIN_MAX_ATTEMPTS} wrong tries. */
export const OFFLINE_PIN_LOCK_MS = 15 * 60_000;

/**
 * How far the device clock may step back (NTP corrections, a manual nudge)
 * before offline writes stop. Steps accumulate: the high-water mark never
 * moves back, so several small steps trip it too.
 */
export const OFFLINE_CLOCK_TOLERANCE_MS = 5 * 60_000;

/** "Connect before 14:00 to keep billing" shows this long before the grant ends (§12.2). */
export const OFFLINE_GRANT_WARN_MS = 6 * 3_600_000;

/** The grant is refreshed on every online start and this often while online (§6.4). */
export const OFFLINE_GRANT_REFRESH_MS = 3_600_000;

/** Why a PIN is refused when it is set (before it reaches native code). */
export type OfflinePinProblem = 'length' | 'weak';

/** Null when `pin` may be a device PIN: 6 digits, not `111111` or `123456`. */
export function offlinePinProblem(pin: string): OfflinePinProblem | null {
  if (!OFFLINE_PIN_PATTERN.test(pin)) return 'length';
  if (isWeakPin(pin)) return 'weak';
  return null;
}

/**
 * The device clock high-water mark (§6.4), kept by native code and persisted.
 *
 * Everything is in **device clock** milliseconds, plus the last measured
 * `server − device` offset, so a device whose clock simply runs a few minutes
 * slow is never mistaken for one that was set back.
 */
export interface OfflineClockState {
  readonly v: 1;
  /** The latest device time ever seen (device clock, epoch ms). */
  readonly highWater: number;
  /** `server − device` at the last server contact (0 before any). */
  readonly skewMs: number;
  /**
   * The clock went back further than the tolerance. Sticky: only a server
   * contact clears it (the device can't tell by itself when it is right again).
   */
  readonly back: boolean;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** A stored state, or null when it isn't one (a hostile or old store). */
export function parseOfflineClock(raw: unknown): OfflineClockState | null {
  const v = raw as Partial<OfflineClockState> | null;
  if (!v || v.v !== 1 || !finite(v.highWater) || !finite(v.skewMs) || typeof v.back !== 'boolean') {
    return null;
  }
  return { v: 1, highWater: v.highWater, skewMs: v.skewMs, back: v.back };
}

/**
 * A tick with no server: the high-water mark follows the device clock
 * forward; a step back beyond the tolerance sets `back`.
 */
export function advanceOfflineClock(
  state: OfflineClockState | null,
  deviceNow: number,
): OfflineClockState {
  if (!state) return { v: 1, highWater: deviceNow, skewMs: 0, back: false };
  if (deviceNow < state.highWater - OFFLINE_CLOCK_TOLERANCE_MS) return { ...state, back: true };
  return { ...state, highWater: Math.max(state.highWater, deviceNow) };
}

/**
 * A server contact (`serverMs` = the server's clock now, already corrected
 * for half the round trip): the server is the authority, so the mark is
 * re-anchored at the device's current time, the offset is remeasured and
 * `back` clears.
 */
export function observeServerTime(
  _state: OfflineClockState | null,
  serverMs: number,
  deviceNow: number,
): OfflineClockState {
  return { v: 1, highWater: deviceNow, skewMs: Math.round(serverMs - deviceNow), back: false };
}

/**
 * The best estimate of the server's clock now: the device clock, never
 * earlier than the high-water mark, plus the last offset. Grant expiry is
 * checked against this (`max(device clock, highWater)`, §6.4).
 */
export function offlineClockNow(state: OfflineClockState | null, deviceNow: number): number {
  if (!state) return deviceNow;
  return Math.max(deviceNow, state.highWater) + state.skewMs;
}
