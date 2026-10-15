import { deviceProfile } from '$lib/device/profile.svelte';
import { IS_SPA } from '$lib/platform';
import type { PageLoad } from './$types';

/**
 * Account › This device › Your PIN (OFF-02c, offline-write-brief §6.5): the
 * signed-in person's own device PIN. App builds only; the web app has no
 * device PINs and explains that instead.
 */
export const load: PageLoad = async (event) => {
  const { user } = await event.parent();
  if (!IS_SPA) return { app: false, shared: null };
  deviceProfile.load(user.id);
  return { app: true, shared: deviceProfile.shared };
};
