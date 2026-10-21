import { fromGuestPath } from '$lib/hosts';

/**
 * The hub's "Find a place" box (CX3, consumer-pages-plan v2 §4.1): not a
 * search across businesses (Luna is no marketplace), only a pasted link or a
 * printed short code. Returns the app route path to open (`/t/<code>`,
 * `/order-online/<slug>`, a tracker, …), or null when the text is neither.
 * Only the path of a pasted link is used: we never navigate off this host.
 */
const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,79}$/;
const ROUTE_PREFIXES = ['/order-online/', '/order/', '/t/', '/track/', '/w/', '/waitlist/track/'];

export function placeRouteFor(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const upper = text.toUpperCase().replace(/[\s-]/g, '');
  if (CODE.test(upper)) return `/t/${upper}`;
  if (SLUG.test(text.toLowerCase()) && !text.includes('/')) {
    return `/order-online/${text.toLowerCase()}`;
  }
  let path: string;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://x.invalid/${text.replace(/^\/+/, '')}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    path = url.pathname.replace(/\/+$/, '') || '/';
    if (url.search) path += url.search;
  } catch {
    return null;
  }
  const pathname = path.split('?')[0]!;
  if (pathname === '/') return null;
  // A long app path stays as it is; a short guest path maps to its route.
  if (ROUTE_PREFIXES.some((p) => pathname.startsWith(p))) {
    const short = pathname.startsWith('/track/') || pathname.startsWith('/w/') ? fromGuestPath(pathname) : null;
    return short ? `${short}${path.slice(pathname.length)}` : path;
  }
  const route = fromGuestPath(pathname);
  if (!route || route === '/hub') return null;
  // A business page: its slug must look like one.
  const slug = /^\/order(?:-online)?\/([^/]+)/.exec(route)?.[1];
  if (slug !== undefined && !SLUG.test(slug)) return null;
  return `${route}${path.slice(pathname.length)}`;
}
