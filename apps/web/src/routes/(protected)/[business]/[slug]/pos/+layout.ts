import { error } from '@sveltejs/kit';
import { posAccess } from '$lib/access/pos-access';
import { inventoryEnabled } from '$lib/access/inventory-access';
import type { LayoutLoad } from './$types';

/**
 * The till's capability gate (PRD 03 POS-FR-01), read from the caller's
 * capability set. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the page instead.
 * The tender list (`settings.paymentMethods`, Q66) is a query on the page
 * (`$lib/pos/tenders-query`), so this load waits for nothing (perf PR 5).
 */
export const load: LayoutLoad = async (event) => {
  const data = await event.parent();
  if (data.outcome !== 'ok') return { pos: null, stock: false };
  const access = posAccess(data.context, data.capabilities);
  if (!access.sell && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return {
    pos: access,
    // Stock states on tiles, only with the `inventory` feature on (D24).
    stock: access.sell && inventoryEnabled(data.capabilities),
    // The till takes the whole plane (no page padding, rail from xl).
    shellFocus: access.sell,
  };
};
