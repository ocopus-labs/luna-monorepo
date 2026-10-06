import { error, redirect } from '@sveltejs/kit';
import { loginUrl, returnToFromUrl, type StaffSession } from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { LayoutServerLoad } from './$types';

/**
 * `staff` route class (§5.1): a staff session is required. No session →
 * `/login?returnTo=<path+query>`; an unreachable API → a retry screen, never
 * `/login` (FND-FR-25).
 */
export const load: LayoutServerLoad = async (event) => {
  event.depends('app:session');
  let session: StaffSession | null;
  try {
    session = await serverApi(event).auth.getSession();
  } catch {
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }
  if (!session) redirect(303, loginUrl(returnToFromUrl(event.url)));

  const { user } = session;
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      role: user.role ?? null,
    },
    impersonatedBy: session.session.impersonatedBy ?? null,
  };
};
