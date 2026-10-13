import { redirect } from '@sveltejs/kit';
import { fetchBusinesses } from '@ocopus/client-core';
import { deviceProfile } from '$lib/device/profile.svelte';
import { loadApi } from '$lib/load/api';
import { IS_SPA } from '$lib/platform';
import type { PageLoad } from './$types';

/**
 * A personal phone's first start (NAT-04): how will you use the app here?
 * A shared device chose its mode at pairing, so it goes straight on. The
 * person's roles decide whether Owner home is offered (never to STAFF or
 * ACCOUNTANT). The web app has no modes.
 */
export const load: PageLoad = async (event) => {
  const { user } = await event.parent();
  if (!IS_SPA) redirect(307, '/dashboard');
  deviceProfile.load(user.id);
  if (deviceProfile.shared) redirect(307, '/start');
  const businesses = await fetchBusinesses(loadApi(event).staff).catch(() => null);
  return {
    roles: (businesses ?? []).map((b) => b.role ?? '').filter(Boolean),
    rolesKnown: businesses !== null,
  };
};
