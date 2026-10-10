import { fetchMaintenance } from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { PageServerLoad } from './$types';

/** pa20: the message and expected end, from the public status endpoint. */
export const load: PageServerLoad = async (event) => {
  const status = await fetchMaintenance(serverApi(event).staff).catch(() => null);
  return {
    maintenance: status
      ? { on: status.on, message: status.message ?? null, until: status.until ?? null }
      : null,
  };
};
