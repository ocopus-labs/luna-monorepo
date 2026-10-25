import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBrandBySlug,
  fetchBrands,
  isBrandOwner,
  loginUrl,
  returnToFromUrl,
} from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import type { LayoutLoad } from './$types';

/**
 * Brand HQ (franchise-plan §5, RX-38): the brand by slug, the caller's HQ
 * role and the coverage counts (RX-36). Only the brand's HQ members get in:
 * the API answers 403 `FRANCHISE_ACCESS_DENIED` to anyone else (an outlet's
 * own staff included, who never have an HQ membership), and
 * `FRANCHISE_INACTIVE` for a suspended brand. A draft brand opens in its
 * create wizard for its owners.
 */
export const load: LayoutLoad = async (event) => {
  const { params } = event;
  const url = event.untrack(() => new URL(event.url.href));
  event.depends(`app:brand:${params.slug}`);
  const api = loadApi(event);

  let home;
  try {
    home = await fetchBrandBySlug(api.staff, params.slug);
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(url), 'session-expired'));
    }
    if (cause instanceof ApiError && cause.status === 403) {
      return {
        outcome: cause.code === 'FRANCHISE_INACTIVE' ? 'inactive' : 'denied',
      } as const;
    }
    if (cause instanceof ApiError && cause.status === 404) {
      return { outcome: 'denied' } as const;
    }
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }

  if (home.brand.incomplete) {
    if (isBrandOwner(home.brand.role)) {
      redirect(303, `/franchise/new?brand=${encodeURIComponent(home.brand.slug)}`);
    }
    return { outcome: 'draft' } as const;
  }

  // The switcher's list: its own failure never blocks the HQ.
  const brands = await fetchBrands(api.staff).catch(() => null);
  return {
    outcome: 'ok',
    brand: home.brand,
    coverage: home.coverage,
    brands,
  } as const;
};
