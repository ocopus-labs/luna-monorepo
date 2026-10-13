import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  contextFailure,
  fetchBusinessContext,
  fetchBusinesses,
  fetchUiCapabilities,
  loginUrl,
  returnToFromUrl,
  type BusinessSummary,
  type ContextFailure,
} from '@ocopus/client-core';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { serverApi } from '$lib/server/api';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { ordersAccess } from '$lib/server/orders-access';
import { clockAccess } from '$lib/server/team-access';
import { serviceCallsAccess } from '$lib/server/service-calls-access';
import { canonicalTenantUrl } from '$lib/tenant/paths';
import { isOwner, planBanner, roleLabel } from '$lib/tenant/shell-data';
import { assistantAccess } from '$lib/server/assistant-access';
import { rememberWorkspace } from '$lib/server/launch';
import type { LayoutServerLoad } from './$types';

/**
 * Tenant context (PRD 00 §3): one context load per slug, the canonical-URL
 * redirect, and one screen per §3.2 outcome. The caller's capability set
 * comes from the API (`GET /business/:id/capabilities`, TAURI-01): the nav
 * and every area's access flags are read from it, so neither this server
 * nor the browser evaluates the capability manifest.
 */
export const load: LayoutServerLoad = async (event) => {
  const { params, url } = event;
  event.depends(`app:business-context:${params.slug}`);
  const api = serverApi(event);

  /** A failed tenant read: sign-in, the retry screen, or its §3.2 outcome. */
  const failure = (cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(url), 'session-expired'));
    }
    const outcome = contextFailure(cause);
    if (outcome === 'retryable') {
      error(503, { message: "Can't reach the server.", kind: 'unreachable' });
    }
    return {
      outcome,
      message: cause instanceof ApiError ? cause.message : null,
    } as const;
  };

  let context;
  try {
    context = await fetchBusinessContext(api.staff, params.slug);
  } catch (cause) {
    return failure(cause);
  }

  // The owner's palette paints the first response (no flash) and follows client navigation.
  event.locals.palette = context.business.palette;

  const canonical = canonicalTenantUrl(url, context.business.type);
  if (canonical) redirect(308, canonical);

  const status = context.business.status;
  if (status !== 'active') {
    const outcome: ContextFailure = status === 'deleted' ? 'deleted' : 'suspended';
    return {
      outcome,
      message: null,
      businessName: context.business.name,
      owner: isOwner(context.role),
    } as const;
  }

  // The installed app's /launch reopens this workspace and surface (pwa-brief §4.2).
  rememberWorkspace(event.cookies, context.business, url.pathname);

  // The switcher's list loads independently: if it fails the shell still
  // renders and the switcher shows its own error (FND-FR-34). The capability
  // set is needed for everything else, so it fails like the context does.
  const businessesLoad: Promise<BusinessSummary[] | null> = fetchBusinesses(api.staff).catch(
    () => null,
  );
  let capabilities: UiCapabilitySet;
  try {
    capabilities = await fetchUiCapabilities(api.staff, context.business.id);
  } catch (cause) {
    await businessesLoad;
    return failure(cause);
  }
  const businesses = await businessesLoad;

  return {
    outcome: 'ok',
    palette: context.business.palette,
    context,
    capabilities,
    businesses,
    nav: buildShellNav(context, capabilities),
    roleLabel: roleLabel(context.role),
    planBanner: planBanner(context),
    // Managers hear about QR / online orders anywhere in the app (ORD-FR-49).
    approvalAlerts: ordersAccess(context, capabilities).approve,
    // Guest calls from the table QR (restroiq-gaps-brief §2): STAFF+, not ACCOUNTANT.
    serviceCalls: serviceCallsAccess(capabilities),
    // The shell's time clock (team-brief §6.1): any member, `team` on.
    clock: clockAccess(capabilities),
    // The docked panel and its launcher (assistant brief §5.6): from the
    // capability set, so a refused role never loads the agent client.
    assistant: assistantAccess(context, capabilities),
  } as const;
};
