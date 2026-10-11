import { OWNER_ROLES, businessRoute, can, type UserRole } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PageServerLoad } from './$types';

/**
 * What the report builder may do (analytics-brief §4, §6.4 an17/an18), from
 * the capability map on the server. The builder is SA/FO/OWN/MGR; anyone
 * else gets the forbidden state and no request is made. Save and delete are
 * checked on their own routes, so a read-only session (support "view as")
 * can run but not save. The staff and category pickers only load where the
 * caller can read the team and the menu.
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { builder: null };
  const ctx = capabilityContext(data.context);
  const allowed = (path: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', features?: string[]) =>
    can(ctx, { route: businessRoute(path, method), ...(features ? { features } : {}) }).allowed;
  // The builder is full analytics (GROWTH, plans v2): a plan denial gets
  // its own notice, not the role one.
  const query = can(ctx, { route: businessRoute('analytics/reports/query', 'POST') });
  return {
    builder: {
      allowed: query.allowed,
      planLocked: !query.allowed && query.reason === 'plan',
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      // An impersonating support session is read-only (an18): run, never save.
      save: allowed('analytics/reports/saved', 'POST') && !data.impersonatedBy,
      deleteSaved: allowed('analytics/reports/saved/:reportId', 'DELETE') && !data.impersonatedBy,
      readOnly: !!data.impersonatedBy,
      saved: allowed('analytics/reports/saved'),
      exportCsv: allowed('analytics/reports/query/export', 'POST'),
      staffPicker: allowed('team', 'GET', ['team']),
      categoryPicker: allowed('menu/categories'),
    },
  };
};
