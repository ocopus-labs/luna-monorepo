import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * `/` is never a page: it hands over to `/launch`, which signs a signed-out
 * visitor in (coming back there) and otherwise opens the last workspace, the
 * only business or the picker, then the role's home. No session is read
 * here, so the answer is the same signed in or out. The query string rides
 * along (`/launch` ignores what it doesn't use).
 *
 * Web build only: the SPA build leaves `(public)` out and generates its own
 * `/` that goes to `/start` (scripts/spa-routes.mjs). On the guest host `/`
 * is rerouted to the customer hub before this route is matched.
 */
export const GET: RequestHandler = ({ url }) => {
  redirect(307, `/launch${url.search}`);
};
