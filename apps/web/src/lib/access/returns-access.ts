import type { BusinessContext } from '@ocopus/client-core';

/**
 * RX-19: who may make a return, and up to how much. The route
 * (`orders.returns.create`) lets STAFF through since the server caps them at
 * the business's `settings.staffReturnLimit`; a STAFF member is offered the
 * return sheet only when that limit is set (> 0). `limit` is the cap the
 * sheet warns at (the server refuses above it, 403
 * `RETAIL_TILL_STAFF_RETURN_LIMIT`); null = no cap (MANAGER+).
 */
export interface ReturnsAccess {
  readonly allowed: boolean;
  readonly limit: number | null;
}

export function returnsAccess(context: BusinessContext, routeAllowed: boolean): ReturnsAccess {
  if (!routeAllowed) return { allowed: false, limit: null };
  if (context.role !== 'staff') return { allowed: true, limit: null };
  const limit = context.business.staffReturnLimit ?? 0;
  return limit > 0 ? { allowed: true, limit } : { allowed: false, limit: null };
}
