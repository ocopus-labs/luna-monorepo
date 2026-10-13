import { redirect } from '@sveltejs/kit';
import { ApiError, postSignInPath, safeReturnTo, type StaffSession } from '@ocopus/client-core';
import { APP_HOME } from '$lib/platform';
import { loadApi } from '$lib/load/api';
import type { LayoutLoad } from './$types';

/**
 * `auth` route class (§5.1): the staff session is read only to bounce
 * someone who is already signed in (PRD 01 AUTH-FR-07). If the API can't be
 * reached the page still renders, with a notice (`apiDown`), so the user
 * knows why signing in may fail; it never pretends they are signed out.
 */
export const load: LayoutLoad = async (event) => {
  event.depends('app:session');
  let session: StaffSession | null = null;
  let apiDown = false;
  try {
    session = await loadApi(event).auth.getSession();
  } catch (error) {
    apiDown = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
  }
  if (session && !session.user.banned) {
    redirect(
      303,
      postSignInPath(session.user, safeReturnTo(event.url.searchParams.get('returnTo'), APP_HOME)),
    );
  }
  return { apiDown };
};
