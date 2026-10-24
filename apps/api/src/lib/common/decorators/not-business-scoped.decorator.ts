import { SetMetadata } from '@nestjs/common';

export const NOT_BUSINESS_SCOPED_KEY = 'not_business_scoped';

/**
 * Tells `BusinessAccessGuard` that a `:businessId` route param on this route
 * is only a value, not a tenant scope: no membership is resolved, no role or
 * feature check runs and `req.businessUser` stays unset.
 *
 * Only for user-scoped routes whose handler scopes every read and write to
 * the session user's own rows, and that must keep working for someone who
 * has left the business (or whose business is suspended). The one use today
 * is `DELETE /users/me/consents/assistant/:businessId` (FND-2): the param
 * used to be named `restaurantId` precisely so the guard would not engage.
 * Never put this on a `business/:businessId/...` route.
 */
export const NotBusinessScoped = () =>
  SetMetadata(NOT_BUSINESS_SCOPED_KEY, true);
