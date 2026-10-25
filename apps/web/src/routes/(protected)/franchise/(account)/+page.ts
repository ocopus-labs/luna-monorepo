import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBrands,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
  type BrandSummary,
} from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import type { PageLoad } from './$types';

/**
 * The brand list (franchise-plan §5, RX-38): the brands whose HQ the caller
 * belongs to. A failed list is shown as such, never as "no brands".
 */
export const load: PageLoad = async (event) => {
  event.depends('account:brands');
  try {
    return { brands: { ok: true as const, data: await fetchBrands(loadApi(event).staff) } };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(event.url), 'session-expired'));
    }
    if (!(cause instanceof ApiError) || cause.status === 0) {
      error(503, { message: "Can't reach the server.", kind: 'unreachable' });
    }
    return {
      brands: { ok: false as const, message: toPresentedError(cause).message } as
        { ok: true; data: BrandSummary[] } | { ok: false; message: string },
    };
  }
};
