import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureAccessGuard } from './feature-access.guard';
import { BUSINESS_FEATURE_KEY } from '../decorators/require-business-feature.decorator';
import { ALLOW_GRACE_WRITES_KEY } from '../decorators/allow-grace-writes.decorator';

/**
 * Builds an ExecutionContext whose reflector metadata resolves to
 * `requiredFeature`, carrying the given request.
 */
/* eslint-disable @typescript-eslint/no-unsafe-return */
function makeCtx(req: any): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => req }),
  } as any;
}
/* eslint-enable @typescript-eslint/no-unsafe-return */

function guardRequiring(
  feature: string | string[] | undefined,
  graceWrites = false,
): FeatureAccessGuard {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === BUSINESS_FEATURE_KEY
        ? feature
        : key === ALLOW_GRACE_WRITES_KEY
          ? graceWrites
          : undefined,
    ),
  } as unknown as Reflector;
  return new FeatureAccessGuard(reflector);
}

const inFuture = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const inPast = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

describe('FeatureAccessGuard', () => {
  it('passes through when the handler requires no feature', async () => {
    const guard = guardRequiring(undefined);
    const req = { businessUser: { restaurant: { enabledFeatures: [] } } };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('passes through on non-business routes (no restaurant context)', async () => {
    const guard = guardRequiring('inventory');
    const req = { businessUser: { role: 'business_owner' } }; // no .restaurant
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('allows when the required feature is enabled', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'GET',
      businessUser: {
        restaurant: {
          enabledFeatures: ['pos', 'orders', 'inventory'],
          featureGraceExpiresAt: null,
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('403s FEATURE_DISABLED when the feature is not enabled', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'GET',
      businessUser: {
        restaurant: {
          enabledFeatures: ['pos', 'orders', 'tables'],
          featureGraceExpiresAt: null,
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_DISABLED', feature: 'inventory' },
    });
    await expect(guard.canActivate(makeCtx(req))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('blocks writes during the grace period (read-only)', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'POST',
      businessUser: {
        restaurant: {
          enabledFeatures: ['inventory'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_GRACE_READONLY', feature: 'inventory' },
    });
  });

  it('allows reads during the grace period', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'GET',
      businessUser: {
        restaurant: {
          enabledFeatures: ['inventory'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('lets an @AllowGraceWrites route write during the grace period (clock in/out)', async () => {
    const guard = guardRequiring('team', true);
    const req = {
      method: 'POST',
      businessUser: {
        restaurant: {
          enabledFeatures: ['team'],
          featureGraceExpiresAt: inFuture(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  it('still refuses an @AllowGraceWrites route when the feature is off', async () => {
    const guard = guardRequiring('team', true);
    const req = {
      method: 'POST',
      businessUser: { restaurant: { enabledFeatures: [] } },
    };
    await expect(guard.canActivate(makeCtx(req))).rejects.toMatchObject({
      response: { code: 'FEATURE_DISABLED' },
    });
  });

  it('allows writes once the grace period has expired', async () => {
    const guard = guardRequiring('inventory');
    const req = {
      method: 'POST',
      businessUser: {
        restaurant: {
          enabledFeatures: ['inventory'],
          featureGraceExpiresAt: inPast(),
        },
      },
    };
    await expect(guard.canActivate(makeCtx(req))).resolves.toBe(true);
  });

  describe('any-of (several slugs)', () => {
    const req = (enabledFeatures: string[], method = 'GET') => ({
      method,
      businessUser: {
        restaurant: { enabledFeatures, featureGraceExpiresAt: null },
      },
    });

    it('allows when any one of the slugs is enabled', async () => {
      const guard = guardRequiring(['menu', 'services']);
      await expect(
        guard.canActivate(makeCtx(req(['pos', 'services']))),
      ).resolves.toBe(true);
      await expect(guard.canActivate(makeCtx(req(['menu'])))).resolves.toBe(
        true,
      );
    });

    it('403s FEATURE_DISABLED naming the first slug when none is enabled', async () => {
      const guard = guardRequiring(['menu', 'services']);
      const err = await guard
        .canActivate(makeCtx(req(['pos'])))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: 'FEATURE_DISABLED',
        feature: 'menu',
        anyOf: ['menu', 'services'],
      });
    });

    it('treats an empty list as no requirement', async () => {
      const guard = guardRequiring([]);
      await expect(guard.canActivate(makeCtx(req([])))).resolves.toBe(true);
    });
  });
});
