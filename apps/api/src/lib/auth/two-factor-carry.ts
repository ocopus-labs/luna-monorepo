import { createHmac, timingSafeEqual } from 'crypto';
import { setRequestCookie } from 'better-auth/cookies';
import { TWO_FACTOR_PENDING_HEADER } from '@ocopus/domain';
import { readDeviceEnrollment, readVerifiedDevice } from './device-auth';

/**
 * Two-step verification for the native apps, which send no cookies
 * (tauri-offline-brief §3.3 step 1, BE-TAURI-02 follow-up).
 *
 * Better Auth's `twoFactor` plugin answers a password sign-in of a 2FA user
 * with `twoFactorRedirect` and a signed `two_factor` cookie naming the
 * pending challenge (10 minutes, single use, attempt-limited). The code step
 * (`/two-factor/verify-totp`, `verify-backup-code`) reads that cookie.
 *
 * For a device-signed request the device bearer plugin copies the cookie's
 * value into the {@link TWO_FACTOR_PENDING_HEADER} response header, **sealed
 * to the device** that signed the password step (an HMAC over the value and
 * the device's binding under a key derived from the auth secret). The app
 * keeps it in memory and sends it back on the code step; the plugin turns it
 * back into the cookie only for a request signed by the same device (or the
 * same enrolling key). So:
 *
 * - a browser never gets or uses the header (no device stamp);
 * - a value lifted off one device is useless on another;
 * - Better Auth still checks its own signature, the challenge's expiry, its
 *   single use and the attempt and lockout limits, exactly as on the web.
 */

/** The Better Auth paths that read the pending challenge. */
export const TWO_FACTOR_CARRY_PATHS: ReadonlySet<string> = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
]);

/**
 * What a device-signed request is bound to: `device:<id>` for a registered
 * device, `enroll:<public key>` for a phone signing in for the first time,
 * null for anything else (a browser, an unsigned request).
 */
export function deviceBinding(
  headers: Headers | null | undefined,
): string | null {
  const id = readVerifiedDevice(headers);
  if (id) return `device:${id}`;
  const enrollment = readDeviceEnrollment(headers);
  return enrollment ? `enroll:${enrollment.publicKey}` : null;
}

function sealKey(secret: string): Buffer {
  return createHmac('sha256', secret)
    .update('ocopus:two-factor-carry:v1')
    .digest();
}

function mac(secret: string, binding: string, value: string): string {
  return createHmac('sha256', sealKey(secret))
    .update(`${binding}\n${value}`)
    .digest('base64url');
}

/** The header value for a pending challenge, bound to `binding`. */
export function sealTwoFactor(
  cookieValue: string,
  binding: string,
  secret: string,
): string {
  const body = Buffer.from(cookieValue, 'utf8').toString('base64url');
  return `${body}.${mac(secret, binding, cookieValue)}`;
}

/** The cookie value inside `sealed` when it was sealed to `binding`, else null. */
export function openTwoFactor(
  sealed: string | null | undefined,
  binding: string | null,
  secret: string,
): string | null {
  if (!sealed || !binding || sealed.length > 1024) return null;
  const dot = sealed.indexOf('.');
  if (dot <= 0 || dot !== sealed.lastIndexOf('.')) return null;
  const value = Buffer.from(sealed.slice(0, dot), 'base64url').toString('utf8');
  if (!value) return null;
  const expected = Buffer.from(mac(secret, binding, value));
  const actual = Buffer.from(sealed.slice(dot + 1));
  return expected.length === actual.length && timingSafeEqual(expected, actual)
    ? value
    : null;
}

/**
 * The request headers Better Auth should see on a code step that carries the
 * sealed challenge, or null to leave the request as it is. `base` is the
 * request's headers (already converted by the bearer step when it had a
 * token). The result has no cookie but the session one (if the bearer step
 * set it) and the pending challenge, and never the carry header itself.
 */
export function twoFactorRequestHeaders(
  base: Headers,
  original: Headers,
  cookieName: string,
  secret: string,
): Headers | null {
  const sealed = original.get(TWO_FACTOR_PENDING_HEADER);
  if (!sealed) return null;
  const binding = deviceBinding(original);
  if (!binding) return null; // a browser: untouched, the header means nothing
  const value = openTwoFactor(sealed, binding, secret);
  const out = new Headers();
  for (const [k, v] of base.entries()) {
    if (k === TWO_FACTOR_PENDING_HEADER) continue;
    // Only the session cookie the bearer step may have set survives.
    if (k === 'cookie' && base === original) continue;
    out.set(k, v);
  }
  if (value) setRequestCookie(out, cookieName, value);
  return out;
}
