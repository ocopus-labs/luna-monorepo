import { error } from '@sveltejs/kit';
import { OWNER_ROLES, uiCapabilities, type UserRole } from '@ocopus/domain/browser';
import { RETAIL_REPORTS, type RetailReportId } from '@ocopus/client-core';
import type { PageLoad } from './$types';

/**
 * RX-46 Reports › Retail gate, read from the caller's evaluated capability
 * set (`analytics.retail`): MANAGER and above and ACCOUNTANT. STAFF get the
 * forbidden state and no request is made (no money for STAFF anywhere). A
 * plan denial keeps the page for the role with a "Full analytics" notice.
 */
export const load: PageLoad = async ({ parent, params }) => {
  if (!(RETAIL_REPORTS as readonly string[]).includes(params.report)) error(404);
  const report = params.report as RetailReportId;
  const data = await parent();
  if (data.outcome !== 'ok') return { report, retail: null };
  const caps = uiCapabilities(data.capabilities);
  const r = caps.result('analytics.retail');
  const planLocked = !r.allowed && r.reason === 'plan';
  return {
    report,
    retail: {
      allowed: r.allowed || planLocked,
      figures: r.allowed,
      planLocked,
      owner: OWNER_ROLES.includes(data.context.role as UserRole),
    },
  };
};
