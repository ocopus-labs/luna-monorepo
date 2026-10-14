import { error } from '@sveltejs/kit';
import { kdsAccess } from '$lib/access/orders-access';
import type { LayoutLoad } from './$types';

/**
 * The kitchen display's gate (PRD 04 ORD-FR-50, -56). The KDS and the hall
 * board are work surfaces: they take the whole screen (`shellFocus`), like
 * the till. A disabled feature or a plan without the KDS renders its state.
 */
export const load: LayoutLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { kds: null, shellFocus: false };
  const allowed = kdsAccess(data.capabilities);
  if (!allowed.view && (allowed.reason === 'deferred' || allowed.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  // A cold offline start (READ-08): the board shows saved orders, read only.
  const access = data.offline
    ? { ...allowed, act: false, complete: false, reprintKot: false, canEnableFeature: false }
    : allowed;
  return { kds: access, shellFocus: access.view };
};
