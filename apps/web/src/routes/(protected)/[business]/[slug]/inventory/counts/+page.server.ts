import { inventoryAccess } from '$lib/server/inventory-access';
import type { PageServerLoad } from './$types';

/** Inventory's gate (inventory-brief §3), from the capability map on the server. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { inventory: null };
  return { inventory: inventoryAccess(data.context, data.capabilities) };
};
