import { error, redirect } from '@sveltejs/kit';
import { USER_ROLES, mapFranchiseRoleToBusinessRole } from '@ocopus/domain/browser';
import {
  ApiError,
  fetchBusiness,
  fetchFranchises,
  fetchOnboarding,
  fetchSetupCapabilities,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
  type BusinessRecord,
  type OnboardingStatus,
} from '@ocopus/client-core';
import type { SetupCapabilities } from '@ocopus/domain/browser';
import { loadApi } from '$lib/load/api';
import type { SetupGate, SetupMode } from '$lib/onboarding/types';
import { tenantBase } from '$lib/tenant/paths';
import type { PageLoad } from './$types';

/**
 * The setup wizard (PRD 02). Universal (TAURI-02): which steps the caller may
 * save comes from the API (`GET /business/:id/capabilities/setup`), so no
 * client evaluates the capability manifest.
 */
export const load: PageLoad = async (event) => {
  const api = loadApi(event).staff;
  const params = event.url.searchParams;
  const resumeId = params.get('resume');
  const franchiseId = params.get('franchise');

  const unauthorized = (cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(event.url), 'session-expired'));
    }
  };

  // ── Resume: the server is the source of truth (ONB-FR-24, -26) ─────────
  if (resumeId) {
    let business: BusinessRecord;
    let role: string;
    let onboarding: OnboardingStatus;
    let can: SetupCapabilities;
    try {
      ({ business, role } = await fetchBusiness(api, resumeId));
      [onboarding, can] = await Promise.all([
        fetchOnboarding(api, resumeId),
        fetchSetupCapabilities(api, resumeId),
      ]);
    } catch (cause) {
      unauthorized(cause);
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
        return {
          gate: { kind: 'not-yours' } as SetupGate,
          business: null,
          mode: { kind: 'new' } as SetupMode,
        };
      }
      error(cause instanceof ApiError && cause.status > 0 ? 500 : 503, {
        message: toPresentedError(cause).message,
        kind: cause instanceof ApiError && cause.status > 0 ? undefined : 'unreachable',
      });
    }
    if (onboarding.isComplete || business.onboardingCompletedAt) {
      redirect(303, `${tenantBase(business.type, business.slug)}/dashboard`);
    }
    // Once the business exists, the wizard wears its palette (`data.palette`;
    // `handleFetch` paints it on the first SSR response from the read above).
    let mode: SetupMode = { kind: 'new' };
    if (business.franchiseId) {
      const franchises = await fetchFranchises(api).catch(() => []);
      const franchise = franchises.find((f) => f.id === business.franchiseId);
      if (franchise) mode = { kind: 'franchise', franchise };
    }
    return {
      gate: null,
      mode,
      palette: business.palette,
      business,
      role,
      onboarding,
      can,
    };
  }

  // ── New business: the franchise check. There is no location limit (D6):
  // each business has its own plan, so creating one is never plan-gated.
  if (!franchiseId) return { gate: null, mode: { kind: 'new' } as SetupMode, business: null };
  let franchises;
  try {
    franchises = await fetchFranchises(api);
  } catch (cause) {
    unauthorized(cause);
    error(503, { message: toPresentedError(cause).message, kind: 'unreachable' });
  }
  return franchiseSetup(franchises, franchiseId, params.get('kind'));
};

/**
 * Franchise mode for a new location (ONB-FR-01): only the brand's owner, and
 * the name comes from the API, never from the query. ML-3: a warehouse is
 * only ever made from the brand (the API refuses it anywhere else), so the
 * kind is read here only.
 */
function franchiseSetup(
  franchises: Awaited<ReturnType<typeof fetchFranchises>>,
  franchiseId: string,
  kind: string | null,
) {
  const franchise = franchises.find((f) => f.id === franchiseId);
  if (
    !franchise ||
    mapFranchiseRoleToBusinessRole(franchise.userRole) !== USER_ROLES.FRANCHISE_OWNER
  ) {
    return {
      gate: { kind: 'not-franchise-owner', franchiseSlug: franchise?.slug ?? null } as SetupGate,
      business: null,
      mode: { kind: 'new' } as SetupMode,
    };
  }
  const mode: SetupMode = {
    kind: 'franchise',
    franchise,
    ...(kind === 'warehouse' && { businessKind: 'warehouse' as const }),
  };
  return { gate: null, mode, business: null };
}
