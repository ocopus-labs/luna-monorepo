import { alterationsAccess } from '$lib/access/alterations-access';
import type { PageLoad } from './$types';

/** RX-49: the alterations gate (`alterations.*`), from the caller's capability set. */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { alterations: null };
  return { alterations: alterationsAccess(data.capabilities) };
};
