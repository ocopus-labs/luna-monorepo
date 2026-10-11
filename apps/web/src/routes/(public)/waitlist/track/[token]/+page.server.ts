import { ApiError, fetchWaitlistTracker, type WaitlistTracker } from '@ocopus/client-core';
import { serverPublicClient } from '$lib/server/display';
import { adoptPalette, redirectOnMaintenance } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/** Why the page can't show a spot. */
type WaitlistTrackBlock = 'missing' | 'expired' | 'unavailable' | 'unreachable';

/**
 * The waitlist tracker's first paint (PRD 19 PUB-FR-26,
 * public-display-tracking-brief §5.2). Public route: no session is read and
 * the API call carries no cookie; the token is the only credential. The
 * response has the spot and the business's public identity only (BE-PUB-09):
 * no guest name, phone or staff notes. The business palette paints the first
 * response. `no-store` here; `no-referrer` and `noindex` in `hooks.server.ts`.
 */
export const load: PageServerLoad = async (event) => {
  event.setHeaders({ 'cache-control': 'no-store' });
  try {
    const tracker = await fetchWaitlistTracker(serverPublicClient(event), event.params.token);
    adoptPalette(event.locals, tracker.business.palette);
    return { tracker, block: null, expiredName: null };
  } catch (err) {
    redirectOnMaintenance(err, event);
    return { tracker: null as WaitlistTracker | null, ...blockOf(err) };
  }
};

function blockOf(err: unknown): { block: WaitlistTrackBlock; expiredName: string | null } {
  if (err instanceof ApiError) {
    if (err.code === 'TRACKING_EXPIRED' || err.status === 410) {
      const details = (err.details ?? {}) as { business?: { name?: unknown } };
      const name = details.business?.name;
      return { block: 'expired', expiredName: typeof name === 'string' ? name : null };
    }
    if (err.status === 404) return { block: 'missing', expiredName: null };
    if (err.code === 'BUSINESS_SUSPENDED' || err.status === 403)
      return { block: 'unavailable', expiredName: null };
  }
  return { block: 'unreachable', expiredName: null };
}
