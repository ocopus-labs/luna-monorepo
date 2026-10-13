import { error } from '@sveltejs/kit';
import { fetchPosSettings, tendersFromSettings } from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import { posAccess } from '$lib/access/pos-access';
import { inventoryEnabled } from '$lib/access/inventory-access';
import type { LayoutLoad } from './$types';

/**
 * The till's capability gate (PRD 03 POS-FR-01), read from the caller's
 * capability set. Deferred or unbacked → 404 (PRD 00 §4.3); a
 * role, feature or grace reason renders its own state in the page instead.
 * The tender list comes from `settings.paymentMethods` (Q66); if that read
 * fails the till offers cash, card and UPI rather than failing to open.
 */
export const load: LayoutLoad = async (event) => {
  const data = await event.parent();
  if (data.outcome !== 'ok') return { pos: null, tenders: [], stock: false };
  const access = posAccess(data.context, data.capabilities);
  if (!access.sell && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  const settings = access.sell
    ? await fetchPosSettings(loadApi(event).staff, data.context.business.id).catch(() => null)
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
