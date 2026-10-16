import {
  OFFLINE_GRANT_WARN_MS,
  offlineGrantStaffEntry,
  type OfflineCaps,
  type OfflineGrantClaims,
  type OfflineGrantRefusal,
  type OfflineGrantStaff,
  type OfflineGrantVerification,
} from '@ocopus/domain/browser';
import type { OfflineClockStatus, OfflinePinStatus } from './pin';

/**
 * May this device take writes offline right now (OFF-02c,
 * offline-write-brief §2.1, §6)? Beside READ-08's `canReadOffline`: that
 * gate only lets a device *show* what it saved; this one says whether the
 * person at the till may *record* sales without the internet.
 *
 * It needs all of:
 * - a native shell (W11: never the browser or the PWA) on a **shared**
 *   device, or (OFF-04b, §2.1 as revised 2026-10-16) the personal device of
 *   an owner or manager, whose grant lists only them;
 * - a grant for this device and business that verified against the pinned or
 *   published keys, checked again now with the clock high-water time, and
 *   not past `exp`;
 * - a clock that hasn't gone back since the last server contact;
 * - someone unlocked with their own device PIN, who is in that grant and may
 *   take orders.
 *
 * Pure: the caller loads the grant, verifies it (`verifyStoredGrant`) and
 * reads the native status. It grants nothing on the server: every command
 * captured offline is checked again there (OFF-03a).
 */

export type OfflineWriteRefusal =
  /** A browser, the PWA or the SSR web: offline writes are app-only (W11). */
  | 'unsupported'
  /** A personal device of a STAFF member (or not MANAGER+ here): no grant (§2.1). */
  | 'not-shared'
  /** No grant stored for this business. */
  | 'no-grant'
  /** The grant's signature, key, device or business didn't check out. */
  | 'grant-invalid'
  /** Past `exp` (measured on the high-water clock). */
  | 'grant-expired'
  /** The device clock went back since the last server contact (§6.4). */
  | 'clock-back'
  /** Nobody unlocked the app with their PIN since it started. */
  | 'not-unlocked'
  /** The person unlocked isn't in the grant (no PIN registered, removed, demoted). */
  | 'not-in-grant'
  /** In the grant, but without `orders`. */
  | 'no-orders';

export type OfflineWriteGate =
  | {
      readonly ok: true;
      readonly staff: OfflineGrantStaff;
      readonly caps: OfflineCaps;
      readonly grantId: string;
      /** Epoch ms (server clock) the grant ends. */
      readonly expiresAt: number;
      /** Less than {@link OFFLINE_GRANT_WARN_MS} left: "Connect before 14:00". */
      readonly expiringSoon: boolean;
      readonly claims: OfflineGrantClaims;
    }
  | {
      readonly ok: false;
      readonly reason: OfflineWriteRefusal;
      /** When a grant verified but something else failed: who may unlock, until when. */
      readonly claims: OfflineGrantClaims | null;
      readonly expiresAt: number | null;
    };

export interface OfflineWriteInput {
  /** Running in the desktop or Android app (not a browser, not the SSR web). */
  readonly native: boolean;
  /** A shared device paired to this business. */
  readonly shared: boolean;
  /**
   * OFF-04b (user decision 2026-10-16): the signed-in person's own device,
   * and their role in this business is MANAGER+. STAFF personal devices stay
   * read-only offline (`not-shared`).
   */
  readonly personal?: boolean;
  /** `verifyStoredGrant(...)` for this device and business; null = none stored. */
  readonly grant: OfflineGrantVerification | null;
  /** The native clock status (the high-water mark). */
  readonly clock: OfflineClockStatus;
  /** The native PIN status (who unlocked). */
  readonly pins: Pick<OfflinePinStatus, 'activeUser' | 'locked'>;
}

const GRANT_INVALID: readonly OfflineGrantRefusal[] = [
  'malformed',
  'unknown_key',
  'bad_signature',
  'not_yet_valid',
  'wrong_device',
  'wrong_business',
];

export function canWriteOffline(input: OfflineWriteInput): OfflineWriteGate {
  const no = (
    reason: OfflineWriteRefusal,
    claims: OfflineGrantClaims | null = null,
  ): OfflineWriteGate => ({
    ok: false,
    reason,
    claims,
    expiresAt: claims ? claims.exp * 1000 : null,
  });
  if (!input.native) return no('unsupported');
  if (!input.shared && !input.personal) return no('not-shared');
  if (!input.grant) return no('no-grant');
  if (!input.grant.ok) {
    return no(GRANT_INVALID.includes(input.grant.reason) ? 'grant-invalid' : 'grant-expired');
  }
  const { claims } = input.grant;
  if (input.clock.back) return no('clock-back', claims);
  const expiresAt = claims.exp * 1000;
  if (input.clock.now >= expiresAt) return no('grant-expired', claims);
  const actor = input.pins.locked ? null : input.pins.activeUser;
  if (!actor) return no('not-unlocked', claims);
  const staff = offlineGrantStaffEntry(claims, actor);
  if (!staff) return no('not-in-grant', claims);
  if (!staff.caps.orders) return no('no-orders', claims);
  return {
    ok: true,
    staff,
    caps: staff.caps,
    grantId: claims.jti,
    expiresAt,
    expiringSoon: expiresAt - input.clock.now < OFFLINE_GRANT_WARN_MS,
    claims,
  };
}

/** The people who may unlock this device offline: in the grant and with a PIN here. */
export function offlineUnlockCandidates(
  claims: OfflineGrantClaims | null,
  pins: Pick<OfflinePinStatus, 'users'>,
): OfflineGrantStaff[] {
  if (!claims) return [];
  const withPin = new Set(pins.users.map((u) => u.userId));
  return claims.staff.filter((s) => withPin.has(s.uid));
}
