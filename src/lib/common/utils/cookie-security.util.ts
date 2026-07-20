/**
 * Cookie security attributes derived from the auth base URL, not `NODE_ENV`.
 *
 * Keying `secure` off `NODE_ENV === 'production'` conflates two unrelated
 * things: how the app is built, and whether it is reachable over TLS. A
 * staging-shaped `.env` used locally (`NODE_ENV=production` with the real
 * `COOKIE_DOMAIN`) makes Better Auth emit
 * `__Secure-…; Domain=example.com; Secure` over `http://localhost`, which the
 * browser silently discards — sign-in returns 200 and the next request is
 * anonymous, with nothing logged on either side.
 *
 * The scheme of the base URL is the fact that actually matters: a `Secure`
 * cookie is only ever usable over https, so read it from there.
 */

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Whether cookies should carry the `Secure` attribute (and the `__Secure-`
 * prefix Better Auth adds alongside it).
 *
 * Unparseable input yields `false` rather than throwing: an invalid base URL is
 * a misconfiguration to surface elsewhere, and defaulting to insecure cookies
 * keeps local dev working instead of failing in a way that looks like a bug in
 * the auth flow itself.
 */
export function useSecureCookies(baseUrl: string): boolean {
  return parseUrl(baseUrl)?.protocol === 'https:';
}

/**
 * The `COOKIE_DOMAIN` to scope cookies to, but only when it actually covers the
 * host being served from.
 *
 * A cookie whose `Domain` does not match the current host is rejected outright,
 * so applying a production domain to a `localhost` request costs the session.
 * Returning `undefined` there leaves the cookie host-only, which is correct for
 * local dev and for any deployment whose host sits outside the configured
 * parent domain.
 */
export function cookieDomain(baseUrl: string): string | undefined {
  const domain = process.env.COOKIE_DOMAIN?.trim().replace(/^\./, '');
  if (!domain) return undefined;

  const host = parseUrl(baseUrl)?.hostname;
  if (!host) return undefined;

  return host === domain || host.endsWith(`.${domain}`) ? domain : undefined;
}
