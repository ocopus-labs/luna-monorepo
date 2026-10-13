import { redirect } from '@sveltejs/kit';
import { fetchBusinessContext, fetchBusinesses, fetchUiCapabilities } from '@ocopus/client-core';
import { landingPath, modeAvailability } from '$lib/device/mode';
import { deviceProfile, type DeviceBusiness } from '$lib/device/profile.svelte';
import { loadApi } from '$lib/load/api';
import { IS_SPA } from '$lib/platform';
import { tenantBase } from '$lib/tenant/paths';
import type { PageLoad } from './$types';

/**
 * The app's start screen (NAT-04): where the staff app opens after launch
 * and after sign-in. No UI of its own, it sends the person on:
 *
 * - a shared device → its business, in its mode (Counter POS → the till,
 *   Captain → the floor, Kitchen display → the KDS);
 * - a personal phone with no mode yet → the mode picker;
 * - a personal phone → the business it last opened (or the only one) in its
 *   mode; with several and none remembered, the business list.
 *
 * A mode the role can't use opens the business home instead. The web app
 * has no modes: `/start` is the account dashboard there.
 */
export const load: PageLoad = async (event) => {
  const { user } = await event.parent();
  if (!IS_SPA) redirect(307, '/dashboard');
  deviceProfile.load(user.id);
  const shared = deviceProfile.shared;
  const personal = deviceProfile.personal;
  if (!shared && !personal?.mode) redirect(307, '/device?setup=1');

  const api = loadApi(event);
  let business: DeviceBusiness | null = shared?.business ?? personal?.lastBusiness ?? null;
  if (!business) {
    const list = await fetchBusinesses(api.staff).catch(() => null);
    const active = (list ?? []).filter((b) => b.status === 'active');
    if (active.length === 1) {
      const [only] = active;
      business = { id: only!.id, name: only!.name, slug: only!.slug, type: only!.type };
    }
  }
  if (!business) redirect(307, '/dashboard');

  const base = tenantBase(business.type, business.slug);
  let target = `${base}/dashboard`;
  try {
    const context = await fetchBusinessContext(api.staff, business.slug);
    const set = await fetchUiCapabilities(api.staff, context.business.id);
    target = landingPath(
      tenantBase(context.business.type, context.business.slug),
      deviceProfile.mode,
      modeAvailability(context.role, set),
    );
  } catch {
    // The tenant layout shows the right state (gone, suspended, offline).
  }
  redirect(307, target);
};
