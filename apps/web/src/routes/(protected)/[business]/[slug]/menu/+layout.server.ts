import { error } from '@sveltejs/kit';
import { catalogAccess } from '$lib/server/catalog-access';
import type { LayoutServerLoad } from './$types';

/**
 * The catalog's capability gate (PRD 08 CAT-FR-01, -08), resolved on the
 * server from the generated capability map. Deferred or unbacked → 404
 * (PRD 00 §4.3); a role, feature or grace reason renders its own state in the
 * layout instead of redirecting.
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { catalog: null };
  const access = catalogAccess(data.context);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { catalog: access };
};
