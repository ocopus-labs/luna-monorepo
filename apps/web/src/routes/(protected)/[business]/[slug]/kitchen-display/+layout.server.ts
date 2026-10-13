import { error } from '@sveltejs/kit';
import { kdsAccess } from '$lib/server/orders-access';
import type { LayoutServerLoad } from './$types';

/**
 * The kitchen display's gate (PRD 04 ORD-FR-50, -56). The KDS and the hall
 * board are work surfaces: they take the whole screen (`shellFocus`), like
 * the till. A disabled feature or a plan without the KDS renders its state.
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { kds: null, shellFocus: false };
  const access = kdsAccess(data.capabilities);
  if (!access.view && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { kds: access, shellFocus: access.view };
};
