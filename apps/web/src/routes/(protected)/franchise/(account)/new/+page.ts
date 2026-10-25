import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBrandBySlug,
  fetchBrandOutlets,
  fetchBrands,
  fetchBusinesses,
  isBrandOwner,
  loginUrl,
  ownedOutletCandidates,
  returnToFromUrl,
} from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import type { PageLoad } from './$types';

/**
 * The create-brand wizard (franchise-plan §2.2 step 1, §5; RX-35 draft,
 * RX-38): name → outlets → finish. The brand is a server-side draft from the
 * first step, so `?brand=<slug>` resumes it on any device. Only the brand's
 * owners resume it; a finished brand goes to its HQ.
 */
export const load: PageLoad = async (event) => {
  event.depends('franchise:wizard');
  const api = loadApi(event).staff;
  const slug = event.url.searchParams.get('brand');

  const fail = (cause: unknown): never => {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(event.url), 'session-expired'));
    }
    if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
      error(404, { message: "This page doesn't exist.", kind: 'not-found' });
    }
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  };

  if (!slug) {
    // Step 1. A draft already started is offered for resuming.
    const brands = await fetchBrands(api).catch(() => []);
    const drafts = brands.filter((b) => b.incomplete && isBrandOwner(b.role));
    return { step: 'name' as const, drafts };
  }

  const home = await fetchBrandBySlug(api, slug).catch(fail);
  if (!isBrandOwner(home.brand.role)) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  if (!home.brand.incomplete) redirect(303, `/franchise/${encodeURIComponent(home.brand.slug)}`);

  const { user } = await event.parent();
  const [outlets, businesses] = await Promise.all([
    fetchBrandOutlets(api, home.brand.id).catch(fail),
    fetchBusinesses(api).catch(() => null),
  ]);
  return {
    step: 'outlets' as const,
    brand: home.brand,
    outlets,
    candidates: businesses ? ownedOutletCandidates(businesses, user.id) : null,
  };
};
