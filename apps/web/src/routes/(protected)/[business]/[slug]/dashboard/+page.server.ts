import { businessRoute, can } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import { catalogAccess } from '$lib/server/catalog-access';
import type { PageServerLoad } from './$types';

/**
 * What the business home may show (capability map, on the server): the
 * setup progress panel only for roles that can read onboarding, the menu
 * summary only for callers who can open the menu.
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { home: null };
  const ctx = capabilityContext(data.context);
  return {
    home: {
      setup: can(ctx, { route: businessRoute('onboarding') }).allowed,
      menu: catalogAccess(data.context).read,
    },
  };
};
