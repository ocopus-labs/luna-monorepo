import { inventoryAccess } from '$lib/access/inventory-access';
import type { PageLoad } from './$types';

/** Inventory's gate (inventory-brief §3), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { inventory: null };
  return { inventory: inventoryAccess(data.context, data.capabilities) };
};
