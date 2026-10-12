import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  contextFailure,
  fetchBusinessContext,
  fetchBusinesses,
  loginUrl,
  returnToFromUrl,
  type BusinessSummary,
  type ContextFailure,
} from '@ocopus/client-core';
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
 * redirect, and one screen per §3.2 outcome. The nav is resolved here from the
 * generated capability map, so the browser gets plain data.
 */
export const load: LayoutServerLoad = async (event) => {
  const { params, url } = event;
  event.depends(`app:business-context:${params.slug}`);
  const api = serverApi(event);

  let context;
  try {
    context = await fetchBusinessContext(api.staff, params.slug);
  } catch (cause) {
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
  // renders and the switcher shows its own error (FND-FR-34).
  const businesses: BusinessSummary[] | null = await fetchBusinesses(api.staff).catch(() => null);

  return {
    outcome: 'ok',
    palette: context.business.palette,
    context,
    businesses,
    nav: buildShellNav(context),
    roleLabel: roleLabel(context.role),
    planBanner: planBanner(context),
    // Managers hear about QR / online orders anywhere in the app (ORD-FR-49).
    approvalAlerts: ordersAccess(context).approve,
    // Guest calls from the table QR (restroiq-gaps-brief §2): STAFF+, not ACCOUNTANT.
    serviceCalls: serviceCallsAccess(context),
    // The shell's time clock (team-brief §6.1): any member, `team` on.
    clock: clockAccess(context),
    // The docked panel and its launcher (assistant brief §5.6): from the
    // capability map, so a refused role never loads the agent client.
    assistant: assistantAccess(context),
  } as const;
};
