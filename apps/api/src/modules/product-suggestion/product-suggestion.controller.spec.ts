import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BusinessAccessGuard } from 'src/lib/common/guards/business-access.guard';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  PRODUCT_SUGGESTION_ROLES,
  ProductSuggestionController,
} from './product-suggestion.controller';

/** Only the people who add products may ask (MANAGER+); STAFF get 403. */
describe('ProductSuggestionController access', () => {
  const guard = new BusinessAccessGuard(
    new Reflector(),
    {} as never,
    {} as never,
  ) as unknown as {
    checkRolesAndPermissions(ctx: ExecutionContext, req: unknown): boolean;
  };
  const ctxFor = (handler: keyof ProductSuggestionController) =>
    ({
      getHandler: () =>
        Reflect.get(ProductSuggestionController.prototype, handler) as object,
      getClass: () => ProductSuggestionController,
    }) as unknown as ExecutionContext;
  const asRole = (role: string) => ({
    businessUser: { role, permissions: [] },
  });

  it.each(['suggest', 'copyPhoto'] as const)(
    '%s: STAFF and ACCOUNTANT get 403',
    (h) => {
      for (const role of [USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT]) {
        expect(() =>
          guard.checkRolesAndPermissions(ctxFor(h), asRole(role)),
        ).toThrow(ForbiddenException);
      }
    },
  );

  it.each(['suggest', 'copyPhoto'] as const)(
    '%s: managers and owners pass',
    (h) => {
      for (const role of [USER_ROLES.MANAGER, USER_ROLES.RESTAURANT_OWNER]) {
        expect(guard.checkRolesAndPermissions(ctxFor(h), asRole(role))).toBe(
          true,
        );
      }
    },
  );

  it('the roles are the catalog managers', () => {
    expect(
      Reflect.getMetadata(BUSINESS_ROLES_KEY, ProductSuggestionController),
    ).toEqual([...PRODUCT_SUGGESTION_ROLES]);
    expect(PRODUCT_SUGGESTION_ROLES).not.toContain(USER_ROLES.STAFF);
  });
});
