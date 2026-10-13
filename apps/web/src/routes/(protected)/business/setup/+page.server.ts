import { error, redirect } from '@sveltejs/kit';
import {
  USER_ROLES,
  mapFranchiseRoleToBusinessRole,
  type SetupCapabilities,
} from '@ocopus/domain/browser';
// Server-only: the setup wizard (outside a tenant) still evaluates its few
// controls here. TAURI-02 moves it behind the API with the rest.
import { setupCapabilities } from '@ocopus/domain';
import {
  ApiError,
  fetchBusiness,
  fetchFranchises,
  fetchOnboarding,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
  type BusinessRecord,
  type OnboardingStatus,
} from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { SetupGate, SetupMode } from '$lib/onboarding/types';
import { tenantBase } from '$lib/tenant/paths';
import type { PageServerLoad } from './$types';

function capabilities(business: BusinessRecord, role: string): SetupCapabilities {
  return setupCapabilities({
    role,
    businessType: business.type,
    businessStatus: business.status,
    enabledFeatures: business.enabledFeatures,
  });
}

export const load: PageServerLoad = async (event) => {
  const api = serverApi(event).staff;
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
    try {
      ({ business, role } = await fetchBusiness(api, resumeId));
      onboarding = await fetchOnboarding(api, resumeId);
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
    // Once the business exists, the wizard wears its palette.
    event.locals.palette = business.palette;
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
      can: capabilities(business, role),
    };
  }

  // ── New business: the franchise check. There is no location limit (D6):
  // each business has its own plan, so creating one is never plan-gated.
  let mode: SetupMode = { kind: 'new' };
  if (franchiseId) {
    let franchises;
    try {
      franchises = await fetchFranchises(api);
    } catch (cause) {
      unauthorized(cause);
      error(503, { message: toPresentedError(cause).message, kind: 'unreachable' });
    }
    // ONB-FR-01: the name comes from the API, never from the query.
    const franchise = franchises.find((f) => f.id === franchiseId);
    if (
      !franchise ||
      mapFranchiseRoleToBusinessRole(franchise.userRole) !== USER_ROLES.FRANCHISE_OWNER
    ) {
      return {
        gate: { kind: 'not-franchise-owner', franchiseSlug: franchise?.slug ?? null } as SetupGate,
        business: null,
        mode,
      };
    }
    mode = { kind: 'franchise', franchise };
  }

  return { gate: null, mode, business: null };
};
