import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBrands,
  fetchBusinesses,
  fetchIncompleteOnboarding,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
  type BrandSummary,
  type BusinessSummary,
  type IncompleteOnboarding,
} from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import type { PageLoad } from './$types';

type Settled<T> = { ok: true; data: T } | { ok: false; message: string };

/**
 * The account dashboard (R14): businesses this user can open, and one resume
 * card per business whose setup isn't finished (PRD 02 ONB-FR-30). The two
 * reads are independent sections (PRD 00 `FND-FR-34`): one failing never
 * blanks the other, and a failed list is never shown as "no businesses".
 */
export const load: PageLoad = async (event) => {
  event.depends('account:businesses');
  const api = loadApi(event).staff;
  const [businesses, incomplete, brands] = await Promise.allSettled([
    fetchBusinesses(api),
    fetchIncompleteOnboarding(api),
    // RX-38: the brands whose HQ this user belongs to. A failure hides the
    // section and the start prompt (the brand list page says it in full).
    fetchBrands(api),
  ]);

  for (const result of [businesses, incomplete]) {
    if (result.status !== 'rejected') continue;
    const cause = result.reason;
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(event.url), 'session-expired'));
    }
  }
  if (
    businesses.status === 'rejected' &&
    incomplete.status === 'rejected' &&
    !(businesses.reason instanceof ApiError && businesses.reason.status > 0)
  ) {
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }

  const settle = <T>(r: PromiseSettledResult<T>): Settled<T> =>
    r.status === 'fulfilled'
      ? { ok: true, data: r.value }
      : { ok: false, message: toPresentedError(r.reason).message };

  return {
    businesses: settle<BusinessSummary[]>(businesses),
    incomplete: settle<IncompleteOnboarding[]>(incomplete),
    brands: settle<BrandSummary[]>(brands),
  };
};
