import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBusinesses,
  fetchIncompleteOnboarding,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
  type BusinessSummary,
  type IncompleteOnboarding,
} from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { PageServerLoad } from './$types';

type Settled<T> = { ok: true; data: T } | { ok: false; message: string };

/**
 * The account dashboard (R14): businesses this user can open, and one resume
 * card per business whose setup isn't finished (PRD 02 ONB-FR-30). The two
 * reads are independent sections (PRD 00 `FND-FR-34`): one failing never
 * blanks the other, and a failed list is never shown as "no businesses".
 */
export const load: PageServerLoad = async (event) => {
  event.depends('account:businesses');
  const api = serverApi(event).staff;
  const [businesses, incomplete] = await Promise.allSettled([
    fetchBusinesses(api),
    fetchIncompleteOnboarding(api),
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
  };
};
