import { redirect } from '@sveltejs/kit';
import {
  fetchBrands,
  fetchBusinessContextWithCapabilities,
  fetchBusinesses,
  fetchUiCapabilities,
} from '@ocopus/client-core';
import { singleBusinessLanding } from '$lib/account/landing';
import { landingPath, modeAvailability } from '$lib/device/mode';
import { deviceProfile, type DeviceBusiness } from '$lib/device/profile.svelte';
import { loadApi } from '$lib/load/api';
import { isLaunchTarget, launchTargetPath } from '$lib/native/shell';
import { offlineShell } from '$lib/offline/session';
import { holdForBoot, preloadLanding } from '$lib/perf/boot';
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
 * A mode the role can't use opens the business home instead.
 *
 * `?go=<target>` (a launcher shortcut, home-screen widget or Quick Settings
 * tile in the Android app, `resolveDeepLink`) opens that screen of the same
 * business instead: the till, the till's camera scan, Orders or Owner home.
 * The tenant layout checks the person's access there as on any screen. The web app
 * has no modes: `/start` (where sign-in lands) is the account dashboard
 * there, except for someone who works at exactly one business they don't
 * own (QA DSH-7), who opens it directly.
 */
/** A shortcut's, widget's or tile's screen (`?go=`), when it names one. */
function openLaunchTarget(base: string, go: string | null): void {
  const path = isLaunchTarget(go) ? launchTargetPath(base, go) : null;
  if (path) redirect(307, path);
}

export const load: PageLoad = async (event) => {
  // The app's cold start: the likely screen's code loads while we ask.
  preloadLanding();
  const { user, offline } = await event.parent();
  const go = event.url.searchParams.get('go');
  // A cold offline start (READ-08): open the remembered business in its
  // mode from what this device saved; the server isn't asked.
  if (offline) {
    deviceProfile.load(user.id);
    const saved = deviceProfile.shared?.business ?? deviceProfile.personal?.lastBusiness ?? null;
    const known = offline.session.businesses;
    const business =
      (saved && known.find((b) => b.id === saved.id)) ?? (known.length === 1 ? known[0] : null);
    if (!business) redirect(307, '/dashboard');
    const base = tenantBase(business.type, business.slug);
    openLaunchTarget(base, go);
    const shell = await offlineShell(offline.session, business.slug);
    const path = shell
      ? landingPath(
          base,
          deviceProfile.mode,
          modeAvailability(shell.context.role, shell.capabilities),
        )
      : `${base}/pos`;
    // The business home has nothing saved to show; the till does.
    redirect(307, path.endsWith('/dashboard') ? `${base}/pos` : path);
  }
  if (!IS_SPA) {
    const api = loadApi(event);
    const [list, brands] = await Promise.all([
      fetchBusinesses(api.staff).catch(() => null),
      fetchBrands(api.staff).catch(() => null),
    ]);
    const only = singleBusinessLanding(list, brands, user.id);
    redirect(307, only ? `${tenantBase(only.type, only.slug)}/dashboard` : '/dashboard');
  }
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
  openLaunchTarget(base, go);
  let target = `${base}/dashboard`;
  try {
    // One round trip for both on the app's cold start (perf PR 5, §2.1.5).
    const both = await fetchBusinessContextWithCapabilities(api.staff, business.slug);
    // The tenant layout of the screen this sends to reads the same (perf).
    holdForBoot(`context:${business.slug}`, both);
    const { context } = both;
    const set = both.capabilities ?? (await fetchUiCapabilities(api.staff, context.business.id));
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
