import { uiCapabilities } from '@ocopus/domain/browser';
import type { PageLoad } from './$types';

/**
 * CQ-21 (R-19): the day close gate, read from the caller's evaluated
 * capability set (`analytics.dayclose`): MANAGER and above. STAFF (no money
 * totals anywhere) and ACCOUNTANT get the restricted state and no request
 * is made; the API refuses them too.
 */
export const load: PageLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { dayClose: null };
  const caps = uiCapabilities(data.capabilities);
  return { dayClose: { allowed: caps.allowed('analytics.dayclose') } };
};
