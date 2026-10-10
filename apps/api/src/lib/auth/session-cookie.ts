import { createHmac } from 'crypto';

/**
 * Better Auth's session cookie, written outside Better Auth (impersonation
 * start and stop, platform-admin brief §9, BE-PA-23).
 *
 * Better Auth signs the cookie with better-call's `signCookieValue`:
 * `${token}.${base64(HMAC-SHA256(secret, token))}`, URL-encoded. The phase-A
 * impersonation wrote the raw token, which Better Auth's signed-cookie read
 * rejects, and its stop looked the signed value up as a token. Express's
 * `res.cookie` URL-encodes the value, so this returns it unencoded.
 */
export function signSessionToken(token: string, secret: string): string {
  const signature = createHmac('sha256', secret).update(token).digest('base64');
  return `${token}.${signature}`;
}

/**
 * The token inside a signed session-cookie value (already URL-decoded), when
 * its signature checks out; otherwise null.
 */
export function verifySessionCookie(
  value: string | undefined | null,
  secret: string,
): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const token = value.slice(0, dot);
  return signSessionToken(token, secret) === value ? token : null;
}
