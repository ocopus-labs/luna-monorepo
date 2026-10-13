import { expensesAccess } from '$lib/access/finance-access';
import type { LayoutLoad } from './$types';

/** The expenses gate (finance-brief §3, §5.3), from the caller's capability set. */
export const load: LayoutLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { expenses: null };
  return { expenses: expensesAccess(data.capabilities) };
};
