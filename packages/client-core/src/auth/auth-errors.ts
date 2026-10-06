import {
  ERROR_HANDLERS,
  toPresentedError,
  type ErrorHandler,
  type PresentedError,
} from '../errors/handlers';

/**
 * Better Auth error codes used by the staff auth pages (PRD 01 §6, pinned
 * from better-auth's error tables). Pages branch on `code`, never on message
 * text (`AUTH-FR-01`). A handler with `message` replaces the server text;
 * without one the server's own message is shown (PRD 00 §7.1).
 */
export const BETTER_AUTH_ERROR_CODES = [
  'INVALID_EMAIL_OR_PASSWORD',
  'EMAIL_NOT_VERIFIED',
  'BANNED_USER',
  'TOO_MANY_ATTEMPTS',
  'INVALID_CODE',
  'INVALID_BACKUP_CODE',
  'INVALID_TWO_FACTOR_COOKIE',
  'TWO_FACTOR_NOT_ENABLED',
  'INVALID_OTP',
  'OTP_EXPIRED',
  'USER_ALREADY_EXISTS',
  'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
  'INVALID_PASSWORD',
] as const;
export type BetterAuthErrorCode = (typeof BETTER_AUTH_ERROR_CODES)[number];

export const AUTH_ERROR_HANDLERS: Readonly<Record<BetterAuthErrorCode, ErrorHandler>> = {
  // AUTH-FR-01: the server's message, inline.
  INVALID_EMAIL_OR_PASSWORD: { kind: 'inline' },
  EMAIL_NOT_VERIFIED: { kind: 'inline', message: 'Verify your email to finish signing in.' },
  // The server's ban message (with its support wording) is shown as is.
  BANNED_USER: { kind: 'forbidden' },
  TOO_MANY_ATTEMPTS: {
    kind: 'inline',
    message: 'Too many wrong codes. Send a new code and try again.',
  },
  INVALID_CODE: {
    kind: 'inline',
    message: "That code didn't work. Codes change every 30 seconds, so use the newest one.",
  },
  INVALID_BACKUP_CODE: {
    kind: 'inline',
    message: "That backup code didn't work. Each code works once.",
  },
  INVALID_TWO_FACTOR_COOKIE: {
    kind: 'session-expired',
    message: 'That sign-in timed out. Enter your password again.',
  },
  TWO_FACTOR_NOT_ENABLED: {
    kind: 'session-expired',
    message: 'Two-step verification is off for this account. Sign in again.',
  },
  INVALID_OTP: {
    kind: 'inline',
    message: "That code isn't right. Check the latest email and try again.",
  },
  OTP_EXPIRED: { kind: 'inline', message: 'That code has expired. Send a new one.' },
  USER_ALREADY_EXISTS: {
    kind: 'conflict',
    message: 'An account with this email already exists.',
  },
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: {
    kind: 'conflict',
    message: 'An account with this email already exists.',
  },
  PASSWORD_TOO_SHORT: { kind: 'validation', message: 'Use at least 8 characters.' },
  PASSWORD_TOO_LONG: { kind: 'validation', message: 'Use 128 characters or fewer.' },
  INVALID_PASSWORD: { kind: 'validation', message: "That password isn't right." },
};

/** `toPresentedError` with the auth codes layered over the platform map. */
export function toPresentedAuthError(error: unknown): PresentedError {
  return toPresentedError(error, { ...ERROR_HANDLERS, ...AUTH_ERROR_HANDLERS });
}

export function isAuthCode(error: PresentedError, ...codes: BetterAuthErrorCode[]): boolean {
  return !!error.code && (codes as string[]).includes(error.code);
}

// ── Form rules shared by register / reset (PRD 01 §6 "Validation") ───────

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const NAME_MAX = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `null` when valid, otherwise the message to show under the field. */
export function validateEmail(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Enter your email address.';
  if (!EMAIL_RE.test(v)) return 'Enter an email like name@example.com.';
  return null;
}

export function validatePassword(value: string): string | null {
  if (!value) return 'Enter a password.';
  if (value.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (value.length > PASSWORD_MAX) return `Use ${PASSWORD_MAX} characters or fewer.`;
  return null;
}

export function validatePasswordConfirm(password: string, confirm: string): string | null {
  if (!confirm) return 'Enter the password again.';
  return confirm === password ? null : "The passwords don't match.";
}

export function validateName(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Enter your name.';
  if (v.length > NAME_MAX) return `Use ${NAME_MAX} characters or fewer.`;
  return null;
}

export function validateOtp(value: string, length = 6): string | null {
  if (value.length === 0) return `Enter the ${length}-digit code.`;
  return new RegExp(`^\\d{${length}}$`).test(value) ? null : `Enter all ${length} digits.`;
}

/**
 * A backup code as Better Auth issues it (`xxxxx-xxxxx`, case-sensitive):
 * only stray whitespace is removed.
 */
export function normaliseBackupCode(value: string): string {
  return value.replace(/\s/g, '');
}
