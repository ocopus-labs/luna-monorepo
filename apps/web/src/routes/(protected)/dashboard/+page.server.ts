import { error, redirect } from '@sveltejs/kit';
import {
  ApiError,
  fetchBusinesses,
  loginUrl,
  returnToFromUrl,
  toPresentedError,
} from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { PageServerLoad } from './$types';

/** The account dashboard: the businesses this user can open (R14 business list). */
export const load: PageServerLoad = async (event) => {
  try {
    return { businesses: await fetchBusinesses(serverApi(event).staff), failure: null };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(303, loginUrl(returnToFromUrl(event.url), 'session-expired'));
    }
    if (cause instanceof ApiError && cause.status === 0) {
      error(503, { message: "Can't reach the server.", kind: 'unreachable' });
    }
    // A failed list is an error state, never "no businesses" (G5).
    return { businesses: null, failure: toPresentedError(cause).message };
  }
};
