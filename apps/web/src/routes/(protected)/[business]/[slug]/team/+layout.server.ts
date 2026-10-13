import { error } from '@sveltejs/kit';
import { teamAccess } from '$lib/server/team-access';
import type { LayoutServerLoad } from './$types';

/**
 * The Team area's gate (PRD 11 §2, team-brief §3), resolved on the server
 * from the generated capability map. Deferred or unbacked → 404; a feature,
 * role or plan reason renders its state in the layout.
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { team: null };
  const access = teamAccess(data.context, data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { team: access };
};
