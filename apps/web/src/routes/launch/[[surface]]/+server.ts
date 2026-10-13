import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  DEVICE_COOKIES,
  fetchBusinessContext,
  fetchUiCapabilities,
  fetchBusinesses,
  loginUrl,
  type StaffSession,
} from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import { launchAccess } from '$lib/access/launch';
import {
  isLaunchSurface,
  launchTarget,
  parseLastSurface,
  parseLastWorkspace,
  pickBusiness,
} from '$lib/pwa/launch';
import { tenantBase } from '$lib/tenant/paths';
import type { RequestHandler } from './$types';

/**
 * The installed app's start URL and shortcuts (pwa-brief §4.2, PWA-03b):
 * `/launch` (`start_url`) and `/launch/pos|orders|kds`. Always a server
 * redirect, never a page. `?source=pwa` is accepted and ignored (it is not
 * stored).
 *
 * Signed out → sign-in, coming back here. Otherwise the last workspace on
 * this device if the user still belongs to it, else their only business,
 * else the business picker; then the surface, or the role's home.
 */
export const GET: RequestHandler = async (event) => {
  const { params, cookies } = event;
  const surface = isLaunchSurface(params.surface) ? params.surface : null;
  if (params.surface && !surface)
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  const here = surface ? `/launch/${surface}` : '/launch';

  const api = serverApi(event);
  let session: StaffSession | null;
  try {
    session = await api.auth.getSession();
  } catch {
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }
  if (!session) redirect(303, loginUrl(here));
  // A platform admin's own session has no business surfaces.
  if (session.user.role === 'super_admin' && !session.session.impersonatedBy)
    redirect(303, '/admin');

  let businesses;
  try {
    businesses = await fetchBusinesses(api.staff);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) redirect(303, loginUrl(here));
    // The picker shows its own error state.
    redirect(303, '/dashboard');
  }
  const last = parseLastWorkspace(cookies.get(DEVICE_COOKIES.lastWorkspace.name));
  const business = pickBusiness(businesses, last);
  if (!business) redirect(303, '/dashboard');

  const base = tenantBase(business.type, business.slug);
  let target: string;
  try {
    const context = await fetchBusinessContext(api.staff, business.slug);
    const capabilities = await fetchUiCapabilities(api.staff, context.business.id);
    target = launchTarget(
      surface,
      launchAccess(context, capabilities),
      parseLastSurface(cookies.get(DEVICE_COOKIES.lastSurface.name)),
    );
  } catch {
    // The tenant layout renders the right state (suspended, unreachable, …).
    target = '/dashboard';
  }
  redirect(303, `${base}${target}`);
};
