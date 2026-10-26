import { OWNER_ROLES, uiCapabilities, type UserRole } from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * RX-33 salespeople report gate, read from the caller's evaluated
 * capability set (`analytics.salespeople`): MANAGER and above and ACCOUNTANT
 * (the payroll roles). STAFF get the forbidden state and no request is made
 * (no money totals for STAFF anywhere). A plan denial keeps the page for the
 * role with a calm "Full analytics is on Growth" notice.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { salespeople: null };
  const caps = uiCapabilities(data.capabilities);
  const r = caps.result('analytics.salespeople');
  const planLocked = !r.allowed && r.reason === 'plan';
  return {
    salespeople: {
      allowed: r.allowed || planLocked,
      figures: r.allowed,
      planLocked,
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
    },
  };
};
