/**
 * Remote manager approval (BE-NAT-01, NAT-08; native-apps-brief §2.2, §6.3
 * E8, §7.2, D-N15, R-N13). The till asks; an owner or manager approves or
 * denies on their phone; the requesting cashier claims an approved request
 * once and gets the same two-minute, single-use approval token the PIN path
 * issues, so the order routes re-validate and consume it exactly as before.
 * The PIN at the till stays.
 */

export const REMOTE_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'denied',
  'cancelled',
  'expired',
] as const;
export type RemoteApprovalStatus = (typeof REMOTE_APPROVAL_STATUSES)[number];

/**
 * How an approver proved it is really them, just now:
 * - `device`: the request is signed by their own personal device (the app's
 *   Keystore key) and the app showed the system biometric / screen-lock
 *   prompt first;
 * - `password`: their account password, checked on the server;
 * - `session`: they signed in within the re-auth window.
 */
export const REMOTE_APPROVAL_REAUTH_METHODS = [
  'device',
  'password',
  'session',
] as const;
export type RemoteApprovalReauthMethod =
  (typeof REMOTE_APPROVAL_REAUTH_METHODS)[number];

export const REMOTE_APPROVAL_LIMITS = {
  /** A pending request waits this long for a decision. */
  requestTtlMs: 3 * 60_000,
  /** An approved request must be claimed by the till within this. */
  claimTtlMs: 2 * 60_000,
  /** `session` re-auth: signed in at most this long ago (brief §7.2: 5 min). */
  reauthWindowMs: 5 * 60_000,
  /** Open (pending) requests one cashier may have at a time. */
  maxOpenPerRequester: 3,
  /** Remote approvals one approver may grant per business day (R-N13 cap). */
  maxApprovalsPerApproverPerDay: 50,
} as const;

/** The socket event the business room gets when a request changes (ids and status only). */
export const REMOTE_APPROVAL_SOCKET_EVENT = 'approval:changed';

/** Owner home re-lock (brief §2.2): minutes in the background before biometric unlock. */
export const OWNER_RELOCK_MINUTES = [1, 5, 15, 30] as const;
export type OwnerRelockMinutes = (typeof OWNER_RELOCK_MINUTES)[number];
export const OWNER_RELOCK_DEFAULT_MINUTES: OwnerRelockMinutes = 5;

export function isOwnerRelockMinutes(v: unknown): v is OwnerRelockMinutes {
  return (
    typeof v === 'number' &&
    (OWNER_RELOCK_MINUTES as readonly number[]).includes(v)
  );
}
