import { expensesAccess } from '$lib/server/finance-access';
import type { LayoutServerLoad } from './$types';

/** The expenses gate (finance-brief §3, §5.3), from the capability map on the server. */
export const load: LayoutServerLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { expenses: null };
  return { expenses: expensesAccess(data.capabilities) };
};
