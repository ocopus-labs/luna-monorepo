/**
 * Redirect-target hygiene (PRD 00 `FND-FR-22`, `-23`, `FND-FR-105`).
 *
 * `safeReturnTo` accepts only a same-origin path: it starts with exactly one
 * `/`, contains no `\`, no scheme and no `//` (also after decoding), and is not
 * an auth route. Anything else becomes the fallback (`/dashboard`).
 */

export const DEFAULT_RETURN_TO = '/dashboard';

/** Auth-class routes (§5.1) are never a return target: they would loop. */
export const AUTH_ROUTES: readonly string[] = [
  '/login',
  '/register',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
];

function decodeFully(value: string): string | null {
  let current = value;
  for (let i = 0; i < 5; i++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (next === current) return current;
    current = next;
  }
  return current;
}

function isUnsafe(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return true;
  // Control characters: URL parsers strip tabs and newlines, which turns
  // `/\t/evil.com` into `//evil.com`.
  for (const ch of path) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  if (pathname.includes('//')) return true;
  return /^\/[a-z][a-z0-9+.-]*:/i.test(pathname);
}

function isAuthRoute(path: string): boolean {
  const pathname = (path.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '') || '/';
  return AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

export function safeReturnTo(value: unknown, fallback: string = DEFAULT_RETURN_TO): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return fallback;
  const decoded = decodeFully(value);
  if (decoded === null || isUnsafe(value) || isUnsafe(decoded) || isAuthRoute(decoded)) {
    return fallback;
  }
  return value;
}

/** The `returnTo` a guard sends: path **and** query of the current URL. */
export function returnToFromUrl(url: URL): string {
  return `${url.pathname}${url.search}`;
}

/** `/login?returnTo=…`, plus `reason=session-expired` after a 401. */
export function loginUrl(returnTo: string, reason?: 'session-expired'): string {
  const params = new URLSearchParams({ returnTo: safeReturnTo(returnTo) });
  if (reason) params.set('reason', reason);
  return `/login?${params.toString()}`;
}

/**
 * Where to go after any successful sign-in (`FND-FR-23`): a platform super
 * admin goes to `returnTo` only if it is under `/admin`, else `/admin`;
 * everyone else to `returnTo` or `/dashboard`.
 */
export function postSignInPath(user: { role?: string | null }, returnTo: unknown): string {
  const target = safeReturnTo(returnTo);
  if (user.role === 'super_admin') {
    return /^\/admin(?:[/?#]|$)/.test(target) ? target : '/admin';
  }
  return target;
}
