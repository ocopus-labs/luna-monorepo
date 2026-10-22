import { error } from '@sveltejs/kit';
import { deliveryAccess } from '$lib/access/delivery-access';
import type { LayoutLoad } from './$types';

/**
 * The Delivery area's gate (delivery-brief §2), read from the caller's
 * capability set. Deferred or unbacked → 404; the feature, role or plan
 * reason renders its state in the layout without a request. The board
 * wants the width: below 1280 px the app rail folds to icons.
 */
export const load: LayoutLoad = async ({ parent, url }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { delivery: null };
  const access = deliveryAccess(data.context, data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  const path = url.pathname.replace(/\/+$/, '');
  const shellRail =
    access.read && (path.endsWith('/delivery/active') || path.endsWith('/delivery/zones'))
      ? ('compact' as const)
      : undefined;
  return { delivery: access, shellRail };
};
