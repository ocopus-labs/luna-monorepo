import { redirect, type RequestHandler } from '@sveltejs/kit';
import { serverConfig } from './env';

/**
 * The legal pages live on the marketing site (MKT-WEB-1): the app's own
 * `/terms` and `/privacy` (linked from sign-up, the auth footer and the
 * consent screen) redirect there, keeping the path and query. The redirect is
 * a permanent 308 only when PUBLIC_MARKETING_URL is set; the built-in
 * fallback gets a temporary 307, because browsers cache a 308 and a wrong
 * fallback domain could never be taken back.
 */
export function legalRedirect(path: '/terms' | '/privacy'): RequestHandler {
  return ({ url }) => {
    const { marketingUrl, marketingUrlSet } = serverConfig();
    redirect(marketingUrlSet ? 308 : 307, `${marketingUrl}${path}${url?.search ?? ''}`);
  };
}
