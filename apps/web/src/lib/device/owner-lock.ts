import {
  OWNER_RELOCK_DEFAULT_MINUTES,
  isOwnerRelockMinutes,
  type OwnerRelockMinutes,
} from '@ocopus/domain/browser';

/**
 * Owner home re-lock (NAT-08, native-apps-brief §2.2: "biometric unlock on
 * re-open after 5 min, because figures are on screen"). Pure rules, so they
 * are unit-tested; the state and the native calls are in `owner-lock.svelte.ts`.
 *
 * Only on a personal phone in the Android app: a shared till or kitchen
 * screen never locks (a manager's PIN guards those), and the web app has no
 * system biometric to ask.
 */

export interface RelockContext {
  /** The Android app (SPA build on Capacitor). */
  readonly inApp: boolean;
  /** This install is paired as a shared device. */
  readonly shared: boolean;
}

export function relockApplies(ctx: RelockContext): boolean {
  return ctx.inApp && !ctx.shared;
}

/** Whether coming back after `pausedAt` needs the unlock (`>=`: five minutes away locks). */
export function shouldRelock(
  pausedAt: number | null,
  now: number,
  minutes: OwnerRelockMinutes,
): boolean {
  if (pausedAt === null || !Number.isFinite(pausedAt)) return false;
  return now - pausedAt >= minutes * 60_000;
}

/** The stored preference, or the default for anything unreadable. */
export function relockMinutesFrom(stored: unknown): OwnerRelockMinutes {
  return isOwnerRelockMinutes(stored) ? stored : OWNER_RELOCK_DEFAULT_MINUTES;
}

/** What the lock screen says when the prompt didn't open or was cancelled. */
export function unlockProblem(code: string | null | undefined): string | null {
  switch (code) {
    case null:
    case undefined:
    case 'BIOMETRIC_CANCELLED':
      return null;
    case 'BIOMETRIC_UNAVAILABLE':
      return 'This phone has no fingerprint, face or screen lock set up. Set one up in the phone’s settings to keep Owner home locked.';
    default:
      return 'That didn’t work. Try again.';
  }
}
