import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionGuard } from './subscription.guard';
import { RequireFeature } from '../decorators/require-feature.decorator';

/**
 * BE-15: `@RequireFeature` resolves the plan from the business owner's
 * subscription (never the caller's), honours a class-level decorator, and
 * refuses with 403 PLAN_FEATURE_REQUIRED.
 */

@Controller('business/:businessId/kitchen-stations')
@RequireFeature('kitchenDisplay')
class ClassGated {
  @Get()
  list() {
    return [];
  }
}

class HandlerGated {
  @RequireFeature('api')
  gated() {
    return true;
  }
  open() {
    return true;
  }
}

function ctx(
  handler: (...a: unknown[]) => unknown,
  cls: new () => unknown,
  req: Record<string, unknown>,
) {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => req }),
  } as never;
}

function setup(access: { business?: boolean; user?: boolean } = {}) {
  const subscriptions = {
    checkBusinessFeatureAccess: jest
      .fn()
      .mockResolvedValue(access.business ?? false),
    checkFeatureAccess: jest.fn().mockResolvedValue(access.user ?? false),
  };
  const guard = new SubscriptionGuard(subscriptions as never, new Reflector());
  return { guard, subscriptions };
}

const manager = {
  session: { user: { id: 'u-manager' } },
  params: { businessId: 'b-1' },
};

describe('SubscriptionGuard (BE-15)', () => {
  it('a manager on a Pro business passes: the owner plan is checked, not the caller', async () => {
    const { guard, subscriptions } = setup({ business: true, user: false });
    await expect(
      guard.canActivate(ctx(ClassGated.prototype.list, ClassGated, manager)),
    ).resolves.toBe(true);
    expect(subscriptions.checkBusinessFeatureAccess).toHaveBeenCalledWith(
      'b-1',
      'kitchenDisplay',
    );
    expect(subscriptions.checkFeatureAccess).not.toHaveBeenCalled();
  });

  it('a class-level @RequireFeature is enforced (it used to be ignored)', async () => {
    const { guard } = setup({ business: false });
    const err = await guard
      .canActivate(ctx(ClassGated.prototype.list, ClassGated, manager))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({
      code: 'PLAN_FEATURE_REQUIRED',
      details: { feature: 'kitchenDisplay' },
    });
  });

  it("the owner's paid plan isn't borrowed by a business whose owner is on Free", async () => {
    const { guard } = setup({ business: false, user: true });
    await expect(
      guard.canActivate(ctx(ClassGated.prototype.list, ClassGated, manager)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a handler-level feature on an account route (no :businessId) checks the caller', async () => {
    const { guard, subscriptions } = setup({ user: true });
    const req = { session: { user: { id: 'u-1' } }, params: {} };
    await expect(
      guard.canActivate(ctx(HandlerGated.prototype.gated, HandlerGated, req)),
    ).resolves.toBe(true);
    expect(subscriptions.checkFeatureAccess).toHaveBeenCalledWith('u-1', 'api');
  });

  it('no feature requirement: allowed without a lookup', async () => {
    const { guard, subscriptions } = setup();
    await expect(
      guard.canActivate(
        ctx(HandlerGated.prototype.open, HandlerGated, manager),
      ),
    ).resolves.toBe(true);
    expect(subscriptions.checkBusinessFeatureAccess).not.toHaveBeenCalled();
  });

  it('no session: 403', async () => {
    const { guard } = setup({ business: true });
    await expect(
      guard.canActivate(
        ctx(ClassGated.prototype.list, ClassGated, {
          params: { businessId: 'b-1' },
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
