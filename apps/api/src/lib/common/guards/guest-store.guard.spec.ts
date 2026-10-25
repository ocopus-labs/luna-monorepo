import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { CAPABILITY_MANIFEST } from '@ocopus/domain';
import { TtlMemo } from '../../cache/ttl-memo';
import {
  GuestStoreGuard,
  isGuestSlugRoute,
  isWarehouseSlug,
} from './guest-store.guard';

/** RX-08: a warehouse has no guest pages. */

/* eslint-disable @typescript-eslint/no-unsafe-return */
const ctx = (req: unknown, type = 'http'): ExecutionContext =>
  ({
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext;
/* eslint-enable @typescript-eslint/no-unsafe-return */

const prismaWith = (kinds: Record<string, string>) => ({
  business: {
    findUnique: jest.fn(({ where }: { where: { slug: string } }) =>
      Promise.resolve(
        kinds[where.slug] ? { businessKind: kinds[where.slug] } : null,
      ),
    ),
  },
});

const guardWith = (kinds: Record<string, string>) => {
  const prisma = prismaWith(kinds);
  return { guard: new GuestStoreGuard(prisma as never), prisma };
};

const req = (path: string, slug: string) => ({
  route: { path },
  params: { slug },
});

describe('isGuestSlugRoute', () => {
  it.each([
    '/api/v1/public/business/:slug/home',
    '/api/v1/public/business/:slug/menu',
    '/api/v1/public/business/:slug/item/:itemId',
    '/api/v1/public/business/:slug/booking',
    '/api/v1/public/business/:slug/reviews',
    '/api/v1/public/business/:slug/delivery/check',
    '/api/v1/public/order/:slug',
    '/api/v1/public/order/:slug/place',
    '/api/v1/public/order/:slug/service-requests',
    '/api/v1/order-online/:slug/checkout',
    '/api/v1/order-online/:slug/items/:menuItemId/reviews',
    '/api/v1/display/:slug/queue',
  ])('covers %s', (path) => {
    expect(isGuestSlugRoute(path)).toBe(true);
  });

  it.each([
    '/api/v1/public/business/:slug/privacy',
    '/api/v1/business/slug/:slug/context',
    '/api/v1/public/order/track/:trackingToken',
    '/api/v1/business/:businessId/orders',
  ])('leaves %s alone', (path) => {
    expect(isGuestSlugRoute(path)).toBe(false);
  });

  it('every anonymous slug route in the manifest is covered, bar the privacy notice', () => {
    const slugRoutes = CAPABILITY_MANIFEST.routes
      .filter(
        (r) =>
          r.mounted &&
          (r.public || r.optionalAuth) &&
          r.path.includes('/:slug'),
      )
      .map((r) => r.path);
    expect(slugRoutes.length).toBeGreaterThan(10);
    const uncovered = slugRoutes.filter((p) => !isGuestSlugRoute(p));
    expect(uncovered).toEqual(['/api/v1/public/business/:slug/privacy']);
  });
});

describe('GuestStoreGuard', () => {
  it('answers a warehouse guest route with the not-found body', async () => {
    const { guard } = guardWith({ 'trendz-dc': 'warehouse' });
    const err = await guard
      .canActivate(ctx(req('/api/v1/public/business/:slug/home', 'trendz-dc')))
      .catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(err.getResponse()).toEqual({
      code: 'BUSINESS_NOT_FOUND',
      message: 'Business not found.',
    });
  });

  it('lets a store through', async () => {
    const { guard } = guardWith({ andheri: 'store' });
    await expect(
      guard.canActivate(ctx(req('/api/v1/order-online/:slug/menu', 'andheri'))),
    ).resolves.toBe(true);
  });

  it('lets an unknown slug through (the service answers its own 404)', async () => {
    const { guard } = guardWith({});
    await expect(
      guard.canActivate(ctx(req('/api/v1/public/order/:slug', 'nobody'))),
    ).resolves.toBe(true);
  });

  it('keeps the privacy notice and staff routes open without a read', async () => {
    const { guard, prisma } = guardWith({ 'trendz-dc': 'warehouse' });
    await expect(
      guard.canActivate(
        ctx(req('/api/v1/public/business/:slug/privacy', 'trendz-dc')),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        ctx(req('/api/v1/business/slug/:slug/context', 'trendz-dc')),
      ),
    ).resolves.toBe(true);
    await expect(guard.canActivate(ctx({}, 'ws'))).resolves.toBe(true);
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
  });

  it('reads each slug once while the answer is fresh', async () => {
    const { guard, prisma } = guardWith({ andheri: 'store' });
    for (let i = 0; i < 3; i++) {
      await guard.canActivate(
        ctx(req('/api/v1/public/business/:slug/menu', 'andheri')),
      );
    }
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(1);
  });
});

describe('isWarehouseSlug memo', () => {
  it('re-reads an unknown slug after 30 s, a known one after 5 min', async () => {
    let now = 1_000_000;
    const clock = () => now;
    const memo = new TtlMemo<boolean>(100, clock);
    const kinds: Record<string, string> = {};
    const prisma = prismaWith(kinds);
    expect(await isWarehouseSlug(prisma as never, memo, 'new-dc', clock)).toBe(
      false,
    );
    kinds['new-dc'] = 'warehouse';
    now += 31_000;
    expect(await isWarehouseSlug(prisma as never, memo, 'new-dc', clock)).toBe(
      true,
    );
    now += 4 * 60_000;
    expect(await isWarehouseSlug(prisma as never, memo, 'new-dc', clock)).toBe(
      true,
    );
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(2);
  });
});
