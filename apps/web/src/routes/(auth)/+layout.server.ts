import { redirect } from '@sveltejs/kit';
import { postSignInPath } from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { LayoutServerLoad } from './$types';

/**
 * `auth` route class (§5.1): the staff session is read only to bounce
 * someone who is already signed in. If the API is unreachable the page still
 * renders; signing in will report the problem.
 */
export const load: LayoutServerLoad = async (event) => {
  event.depends('app:session');
  let session = null;
  try {
    session = await serverApi(event).auth.getSession();
  } catch {
    session = null;
  }
  if (session) redirect(303, postSignInPath(session.user, event.url.searchParams.get('returnTo')));
  return {};
};
