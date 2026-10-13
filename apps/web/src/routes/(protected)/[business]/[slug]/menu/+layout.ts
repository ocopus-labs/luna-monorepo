import { error } from '@sveltejs/kit';
import { catalogAccess } from '$lib/access/catalog-access';
import { inventoryAccess } from '$lib/access/inventory-access';
import type { LayoutLoad } from './$types';

/**
 * The catalog's capability gate (PRD 08 CAT-FR-01, -08), read from the
 * caller's capability set. Deferred or unbacked → 404
 * (PRD 00 §4.3); a role, feature or grace reason renders its own state in the
 * layout instead of redirecting.
 */
export const load: LayoutLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { catalog: null, inventory: null };
  const access = catalogAccess(data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  // Recipes, food cost and stock states exist only with `inventory` on (D24).
  const stock = inventoryAccess(data.context, data.capabilities);
  return { catalog: access, inventory: stock.read ? stock : null };
};
