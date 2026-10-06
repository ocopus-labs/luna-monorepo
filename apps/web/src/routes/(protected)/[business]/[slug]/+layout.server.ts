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
import { canonicalTenantUrl } from '$lib/tenant/paths';
import { isOwner, planBadge, planNotice, roleLabel } from '$lib/tenant/shell-data';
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

  // The switcher's list loads independently: if it fails the shell still
  // renders and the switcher shows its own error (FND-FR-34).
  let businesses: BusinessSummary[] | null = null;
  try {
    businesses = await fetchBusinesses(api.staff);
  } catch {
    businesses = null;
  }

  return {
    outcome: 'ok',
    context,
    businesses,
    nav: buildShellNav(context),
    roleLabel: roleLabel(context.role),
    planBadge: planBadge(context),
    planNotice: planNotice(context),
  } as const;
};
