/**
 * Tenant URL helpers (PRD 00 §3.1): tenant routes are `/{business.type}/{slug}/…`;
 * the type segment is display-only and canonicalised from the context.
 */

export function tenantBase(type: string, slug: string): string {
  return `/${encodeURIComponent(type)}/${encodeURIComponent(slug)}`;
}

/**
 * The canonical URL when the type segment is wrong, keeping the rest of the
 * path and the query (`/cafe/acme/orders?x=1` → `/restaurant/acme/orders?x=1`);
 * `null` when it is already canonical.
 */
export function canonicalTenantUrl(url: URL, actualType: string): string | null {
  const segments = url.pathname.split('/');
  if (segments[1] === actualType) return null;
  segments[1] = encodeURIComponent(actualType);
  return `${segments.join('/')}${url.search}`;
}

/**
 * The nav entry the current path belongs to: the longest href that equals
 * the path or is a parent of it (so `/dashboard/analytics` beats `/dashboard`).
 */
export function activeHref(pathname: string, hrefs: readonly string[]): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  let best: string | null = null;
  for (const href of hrefs) {
    if ((path === href || path.startsWith(`${href}/`)) && (!best || href.length > best.length)) {
      best = href;
    }
  }
  return best;
}
