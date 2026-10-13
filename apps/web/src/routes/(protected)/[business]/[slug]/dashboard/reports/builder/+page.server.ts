import { OWNER_ROLES, uiCapabilities, type UserRole } from '@ocopus/domain/browser';
import type { PageServerLoad } from './$types';

/**
 * What the report builder may do (analytics-brief §4, §6.4 an17/an18), read
 * from the caller's evaluated capability set (`analytics.*`). The builder is
 * SA/FO/OWN/MGR; anyone else gets the forbidden state and no request is
 * made. Save and delete are checked on their own routes, so a read-only
 * session (support "view as") can run but not save. The staff and category
 * pickers only load where the caller can read the team and the menu.
 */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { builder: null };
  const caps = uiCapabilities(data.capabilities);
  const allowed = caps.allowed;
  // The builder is full analytics (GROWTH, plans v2): a plan denial gets
  // its own notice, not the role one.
  const query = caps.result('analytics.query');
  return {
    builder: {
      allowed: query.allowed,
      planLocked: !query.allowed && query.reason === 'plan',
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
      // An impersonating support session is read-only (an18): run, never save.
      save: allowed('analytics.saved.create') && !data.impersonatedBy,
      deleteSaved: allowed('analytics.saved.remove') && !data.impersonatedBy,
      readOnly: !!data.impersonatedBy,
      saved: allowed('analytics.saved'),
      exportCsv: allowed('analytics.query.export'),
      staffPicker: allowed('analytics.team'),
      categoryPicker: allowed('analytics.categories'),
    },
  };
};
