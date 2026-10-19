import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  contextFailure,
  fetchBusinessContextWithCapabilities,
  fetchBusinesses,
  fetchUiCapabilities,
  loginUrl,
  returnToFromUrl,
  type BusinessSummary,
  type ContextFailure,
} from '@ocopus/client-core';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { loadApi } from '$lib/load/api';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { ordersAccess } from '$lib/access/orders-access';
import { clockAccess } from '$lib/access/team-access';
import { serviceCallsAccess } from '$lib/access/service-calls-access';
import { canonicalTenantUrl } from '$lib/tenant/paths';
import { isOwner, planBanner, roleLabel } from '$lib/tenant/shell-data';
import { assistantAccess } from '$lib/access/assistant-access';
import { offlineMode } from '$lib/offline/read-only.svelte';
import { offlineShell } from '$lib/offline/session';
import { takeFromBoot } from '$lib/perf/boot';
import type { LayoutLoad } from './$types';

/**
 * Tenant context (PRD 00 §3): one context load per slug, the canonical-URL
 * redirect, and one screen per §3.2 outcome. The caller's capability set
 * comes from the API (`GET /business/:id/capabilities`, TAURI-01): the nav
 * and every area's access flags are read from it, so no client evaluates the
 * capability manifest. Universal (TAURI-02): it runs on the server for the
 * first request and in the browser (or the SPA) after that.
 */
export const load: LayoutLoad = async (event) => {
  const { params } = event;
  // The URL is only read for redirects (returnTo, the canonical type
  // segment), never for what this layout loads: untracked, so moving
  // between pages of one business doesn't re-run the context, capability
  // and business-list reads (a tablet waited 2-10 s per tap on them). The
  // type segment is `params.business`, which still re-runs it. A copy:
  // the tracked URL itself would still register the read when used later.
  const url = event.untrack(() => new URL(event.url.href));
  event.depends(`app:business-context:${params.slug}`);
  const api = loadApi(event);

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

  /**
   * A cold offline start of the app builds (READ-08, §6.3): the shell this
   * device saved for the business, read only. Asked only after the context
   * read failed to reach the server (so an online boot stays parallel), and
   * only when the session layout itself opened offline. Write actions are
   * refused (the transport guard) and disabled on screen.
   */
  const offline = async () => {
    const parentData = await event.parent();
    if (!parentData.offline) return null;
    const saved = await offlineShell(parentData.offline.session, params.slug);
    if (!saved) error(503, { message: "Can't reach the server.", kind: 'unreachable' });
    const canonical = canonicalTenantUrl(url, saved.context.business.type);
    if (canonical) redirect(308, canonical);
    offlineMode.setShell(saved.savedAt, saved.context.business.timezone);
    const businesses: BusinessSummary[] = parentData.offline.session.businesses.map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      type: b.type,
      status: 'active',
      role: b.role,
    }));
    return {
      outcome: 'ok',
      palette: saved.context.business.palette,
      context: saved.context,
      capabilities: saved.capabilities,
      businesses,
      nav: buildShellNav(saved.context, saved.capabilities),
      roleLabel: roleLabel(saved.context.role),
      // Nothing that would call the server or sell: no plan banner, alerts,
      // guest calls, time clock or assistant while offline.
      planBanner: null,
      approvalAlerts: false,
      serviceCalls: null,
      clock: null,
      assistant: null,
      offline: true,
    } as const;
  };

  let context;
  // The capability set rides along with the context (perf PR 5, §2.1.5);
  // null means read it separately, as before.
  let includedCapabilities: UiCapabilitySet | null;
  try {
    // `/start` read this a moment ago on the app's cold start ($lib/perf/boot).
    ({ context, capabilities: includedCapabilities } =
      takeFromBoot<Awaited<ReturnType<typeof fetchBusinessContextWithCapabilities>>>(
        `context:${params.slug}`,
      ) ?? (await fetchBusinessContextWithCapabilities(api.staff, params.slug)));
  } catch (cause) {
    // Only a server that couldn't be reached (never a 4xx answer), and only
    // when the session layout itself opened offline.
    if (contextFailure(cause) === 'retryable') {
      const saved = await offline();
      if (saved) return saved;
    }
    return failure(cause);
  }

  // The owner's palette follows client navigation (`data.palette`, root
  // layout); on the first SSR response `handleFetch` paints it from this
  // context read (no flash), and the SPA keeps the last one for its boot.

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

  // The installed app's /launch device cookies (pwa-brief §4.2) are set by
  // the web server: `hooks.server.ts` on a full load, `POST /launch/remember`
  // after a client navigation (the layout component).

  // The switcher's list loads independently: if it fails the shell still
  // renders and the switcher shows its own error (FND-FR-34). The capability
  // set is needed for everything else, so it fails like the context does.
  const businessesLoad: Promise<BusinessSummary[] | null> = fetchBusinesses(api.staff).catch(
    () => null,
  );
  let capabilities: UiCapabilitySet;
  try {
    capabilities =
      includedCapabilities ?? (await fetchUiCapabilities(api.staff, context.business.id));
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
    offline: false,
  } as const;
};
