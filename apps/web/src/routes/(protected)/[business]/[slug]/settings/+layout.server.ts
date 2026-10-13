import { error } from '@sveltejs/kit';
import { settingsAccess } from '$lib/server/settings-access';
import { RAIL_ITEMS } from '$lib/settings/access';
import type { LayoutServerLoad } from './$types';

/**
 * The settings area's gate (PRD 16 SET-FR-01), resolved on the server from
 * the generated capability map. A caller with no readable section gets the
 * forbidden state in the shell (never a form); a deferred or unbacked route
 * is a 404.
 */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { settings: null };
  const access = settingsAccess(data.context, data.capabilities);
  const any = RAIL_ITEMS.some((i) => access.sections[i.id].read);
  if (!any && Object.values(access.sections).every((s) => s.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  return { settings: access };
};
