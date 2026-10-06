import { error, redirect } from '@sveltejs/kit';
import {
  fetchEffectiveConsent,
  loginUrl,
  returnToFromUrl,
  type StaffSession,
} from '@ocopus/client-core';
import { serverApi } from '$lib/server/api';
import type { LayoutServerLoad } from './$types';

/** Consents every staff user needs for the current policy (PRD 01 AUTH-FR-30). */
const REQUIRED_CONSENTS = ['essential', 'data_processing'] as const;
const CONSENT_PATH = '/consent';

/**
 * `staff` route class (§5.1): a staff session is required. No session →
 * `/login?returnTo=<path+query>`; an unreachable API → a retry screen, never
 * `/login` (FND-FR-25). A user without the required consent is held on the
 * consent step before any staff shell renders (AUTH-FR-30), except while an
 * admin impersonates them (PRD 01 §9 edge case 8).
 */
export const load: LayoutServerLoad = async (event) => {
  event.depends('app:session');
  const api = serverApi(event);
  let session: StaffSession | null;
  try {
    session = await api.auth.getSession();
  } catch {
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }
  if (!session) redirect(303, loginUrl(returnToFromUrl(event.url)));

  const impersonatedBy = session.session.impersonatedBy ?? null;
  if (!impersonatedBy && event.url.pathname !== CONSENT_PATH) {
    // A failed consent read doesn't lock anyone out; the next load asks again.
    const effective = await fetchEffectiveConsent(api.staff).catch(() => null);
    if (effective && REQUIRED_CONSENTS.some((type) => effective[type] !== true)) {
      redirect(303, `${CONSENT_PATH}?returnTo=${encodeURIComponent(returnToFromUrl(event.url))}`);
    }
  }

  const { user } = session;
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      role: user.role ?? null,
    },
    impersonatedBy,
  };
};
