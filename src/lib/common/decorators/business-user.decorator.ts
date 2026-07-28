import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { RequestBusinessUser } from '../types/business-user.type';

/**
 * The membership `BusinessAccessGuard` already resolved for this request.
 *
 * Always populated on a business-scoped route: the guard throws before the
 * handler runs if it cannot resolve one. Prefer this to re-querying
 * `BusinessUser` — see `RequestBusinessUser` for the two cases where the query
 * gives a different, wrong answer.
 */
export const CurrentBusinessUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestBusinessUser => {
    // Not optional in practice: BusinessAccessGuard throws before the handler
    // runs if it cannot resolve one, so this is only reachable on a route that
    // already has it.
    const request = ctx
      .switchToHttp()
      .getRequest<{ businessUser: RequestBusinessUser }>();
    return request.businessUser;
  },
);
