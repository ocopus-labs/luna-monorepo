/**
 * The device PIN and clock bridge (OFF-02c, offline-write-brief §6.4–6.5),
 * the shape both native shells expose: Rust commands in the Windows app
 * (`apps/desktop/src-tauri/src/session.rs`) and `@ocopus/capacitor-device`'s
 * `OfflineVault` on Android. client-core never imports a shell; the app
 * passes the bridge in.
 *
 * The PIN crosses once to be set or checked; it is hashed (Argon2id) and
 * compared on the native side, and only the outcome comes back. Nothing here
 * stores a PIN, a hash or a token.
 */

/** One person with a device PIN here. Never the hash. */
export interface OfflinePinUser {
  readonly userId: string;
  /** Kept on the device after they sign out. */
  readonly keep: boolean;
  /** Tries left before the PIN locks (0 while locked). */
  readonly remaining: number;
  /** Server-clock ms while locked after 5 wrong tries. */
  readonly lockedUntil: number | null;
  /** Locked until they sign in online (a second lockout, brief §6.5). */
  readonly needsOnline: boolean;
  readonly setAt: number;
}

export interface OfflineClockStatus {
  /** Device clock ms. */
  readonly highWater: number;
  readonly skewMs: number;
  /** The device clock went back: offline writes stop until a server contact. */
  readonly back: boolean;
  /** Best estimate of the server clock: `max(device, highWater) + skew`. */
  readonly now: number;
}

export interface OfflinePinStatus {
  /** The app is locked: the native side holds the session token back. */
  readonly locked: boolean;
  /** Who unlocked the app last with their PIN (null since start or sign-in). */
  readonly activeUser: string | null;
  /** The person signed in online on this device. */
  readonly sessionUser: string | null;
  /** The signed-in person has a PIN here. */
  readonly set: boolean;
  readonly users: readonly OfflinePinUser[];
  readonly clock: OfflineClockStatus;
}

export interface OfflineUnlockResult {
  readonly unlocked: boolean;
  readonly remaining: number;
  readonly lockedUntil: number | null;
  /** Locked until that person signs in online with their password. */
  readonly needsOnline: boolean;
}

/** A manager's PIN check for an approval (OFF-07). The PIN never comes back. */
export interface OfflineApproverResult {
  readonly verified: boolean;
  readonly remaining: number;
  readonly lockedUntil: number | null;
  readonly needsOnline: boolean;
}

export interface OfflinePinBridge {
  status(): Promise<OfflinePinStatus>;
  /** Who the session token belongs to (call after reading the session online). */
  setSessionUser(userId: string): Promise<OfflinePinStatus>;
  /** The signed-in person's own PIN (6 digits; `keep` = survive sign-out). */
  setPin(userId: string, pin: string, keep: boolean): Promise<OfflinePinStatus>;
  clearPin(userId: string): Promise<OfflinePinStatus>;
  unlock(userId: string, pin: string): Promise<OfflineUnlockResult>;
  /**
   * OFF-07 (offline-write-brief §9): check a manager's own device PIN on
   * this device to approve someone else's action, without unlocking the app
   * as them (whoever is using it stays the actor). Same Argon2id record and
   * the same 5 wrong → 15 min lock (on the high-water clock) as `unlock`;
   * refused (`LOCKED`) while the app itself is locked.
   */
  verifyApprover(userId: string, pin: string): Promise<OfflineApproverResult>;
  /** Lock now; a no-op without a PIN on the device or a session. */
  lock(): Promise<OfflinePinStatus>;
  /** A tick, or a server contact when `serverMs` is the server's clock now. */
  clock(serverMs?: number): Promise<OfflineClockStatus>;
}

/** Native refusals the screens tell apart (`{ code }` on the rejection). */
export type OfflinePinErrorCode =
  | 'LOCKED'
  | 'OTHER_USER'
  | 'NO_PIN'
  | 'NOT_SIGNED_IN_USER'
  | 'SIGNED_OUT'
  | 'PIN_USERS_FULL'
  | 'INVALID_INPUT'
  | 'KEYSTORE';

export function offlinePinErrorCode(error: unknown): OfflinePinErrorCode | 'UNKNOWN' {
  const code = (error as { code?: unknown } | null)?.code;
  const known: readonly string[] = [
    'LOCKED',
    'OTHER_USER',
    'NO_PIN',
    'NOT_SIGNED_IN_USER',
    'SIGNED_OUT',
    'PIN_USERS_FULL',
    'INVALID_INPUT',
    'KEYSTORE',
  ];
  return typeof code === 'string' && known.includes(code)
    ? (code as OfflinePinErrorCode)
    : 'UNKNOWN';
}
