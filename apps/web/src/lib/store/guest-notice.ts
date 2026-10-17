import { BRAND } from '@ocopus/brand';
import { guestNoticePath } from '@ocopus/domain/browser';
import { IS_SPA } from '$lib/platform';

/**
 * Where the guest notice Luna hosts for a restaurant lives (compliance PR-5).
 * On the web it's this origin's `/privacy/<slug>`; the app builds (no store
 * routes inside) link to the web app's origin instead.
 */
export function guestNoticeHref(slug: string): string {
  const path = guestNoticePath(slug);
  return IS_SPA ? `${BRAND.appUrl}${path}` : path;
}
