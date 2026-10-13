import { error } from '@sveltejs/kit';
import { fetchPosSettings, tendersFromSettings } from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import { posAccess } from '$lib/server/pos-access';
import { inventoryEnabled } from '$lib/server/inventory-access';
import type { LayoutServerLoad } from './$types';

/**
 * The till's capability gate (PRD 03 POS-FR-01), resolved on the server from
 * the generated capability map. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the page instead.
 * The tender list comes from `settings.paymentMethods` (Q66); if that read
 * fails the till offers cash, card and UPI rather than failing to open.
 */
export const load: LayoutServerLoad = async (event) => {
  const data = await event.parent();
  if (data.outcome !== 'ok') return { pos: null, tenders: [], stock: false };
  const access = posAccess(data.context, data.capabilities);
  if (!access.sell && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  const settings = access.sell
    ? await fetchPosSettings(serverApi(event).staff, data.context.business.id).catch(() => null)
    : null;
  return {
    pos: access,
    tenders: access.pay ? tendersFromSettings(settings?.paymentMethods ?? null) : [],
    // Stock states on tiles, only with the `inventory` feature on (D24).
    stock: access.sell && inventoryEnabled(data.capabilities),
    // The till takes the whole plane (no page padding, rail from xl).
    shellFocus: access.sell,
  };
};
