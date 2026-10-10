import { redirect, type RequestHandler } from '@sveltejs/kit';
import { serverConfig } from './env';

/**
 * The legal pages live on the marketing site (MKT-WEB-1): the app's own
 * `/terms` and `/privacy` (linked from sign-up, the auth footer and the
 * consent screen) 308 there, keeping the path.
 */
export function legalRedirect(path: '/terms' | '/privacy'): RequestHandler {
  return () => redirect(308, `${serverConfig().marketingUrl}${path}`);
}
