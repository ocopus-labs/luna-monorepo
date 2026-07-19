import { ForbiddenException } from '@nestjs/common';
import { FranchiseService } from './franchise.service';

/**
 * Franchise authorization.
 *
 * These endpoints were reachable cross-tenant by any authenticated user who
 * knew a franchise UUID — they took no userId and never checked membership.
 * These tests pin the fix: every franchise-id-scoped method must reject a
 * non-member, reads are open to any active member, and mutations are
 * owner-only. `pushMenuToLocations` gets extra coverage because it is a
 * destructive cross-location write.
 */

type Role = 'franchise_owner' | 'manager' | 'viewer';

/** `membership` = the FranchiseUser row findFirst resolves to, or null. */
const makeService = (membership: { role: Role } | null) => {
  const prisma = {
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(membership),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'f-1',
        name: 'Acme',
        menuTemplate: { categories: ['mains'] },
      }),
    },
    restaurant: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'b-1', name: 'Location 1' }]),
    },
    order: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    menuItem: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const service = new FranchiseService(prisma as any);
  return { service, prisma };
};

/** Every method that takes a franchise id and previously had no authz. */
const readMethods: [string, (s: FranchiseService) => Promise<unknown>][] = [
  ['getBusinesses', (s) => s.getBusinesses('f-1', 'u-outsider')],
  ['getStaff', (s) => s.getStaff('f-1', 'u-outsider')],
  [
    'getAggregatedAnalytics',
    (s) => s.getAggregatedAnalytics('f-1', 'u-outsider'),
  ],
  [
    'getLocationComparison',
    (s) => s.getLocationComparison('f-1', 'u-outsider'),
  ],
  ['getAuditTrail', (s) => s.getAuditTrail('f-1', 'u-outsider')],
];

describe('FranchiseService — cross-tenant reads', () => {
  it.each(readMethods)('%s rejects a non-member', async (_name, call) => {
    const { service } = makeService(null);
    await expect(call(service)).rejects.toThrow(ForbiddenException);
  });

  it.each(readMethods)('%s allows a franchise viewer', async (_name, call) => {
    const { service } = makeService({ role: 'viewer' });
    await expect(call(service)).resolves.toBeDefined();
  });

  it('does not query business data when access is denied', async () => {
    const { service, prisma } = makeService(null);

    await expect(service.getStaff('f-1', 'u-outsider')).rejects.toThrow(
      ForbiddenException,
    );

    // The authz check must short-circuit before any data read — otherwise a
    // timing difference still discloses whether the franchise exists.
    expect(prisma.franchiseUser.findMany).not.toHaveBeenCalled();
  });
});

describe('FranchiseService.pushMenuToLocations', () => {
  it('rejects a non-member', async () => {
    const { service, prisma } = makeService(null);

    await expect(
      service.pushMenuToLocations('f-1', 'u-outsider'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.menuItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['manager', 'viewer'] as const)(
    'rejects a franchise %s — menu sync is owner-only',
    async (role) => {
      const { service, prisma } = makeService({ role });

      await expect(
        service.pushMenuToLocations('f-1', 'u-staff'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('allows the franchise owner', async () => {
    const { service } = makeService({ role: 'franchise_owner' });

    await expect(
      service.pushMenuToLocations('f-1', 'u-owner'),
    ).resolves.toEqual(expect.objectContaining({ synced: 1 }));
  });

  it('re-scopes caller-supplied locationIds by franchiseId', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });

    // A caller passing a business belonging to someone else's franchise must
    // not be able to reach it — the franchiseId filter has to survive.
    await service.pushMenuToLocations('f-1', 'u-owner', ['b-1', 'b-other']);

    expect(prisma.restaurant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          franchiseId: 'f-1',
          id: { in: ['b-1', 'b-other'] },
        }),
      }),
    );
  });

  it('writes every location in one transaction', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });
    prisma.restaurant.findMany.mockResolvedValue([
      { id: 'b-1' },
      { id: 'b-2' },
    ]);

    await service.pushMenuToLocations('f-1', 'u-owner');

    // A mid-sync failure must not leave the franchise half-updated.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(2);
  });
});

describe('FranchiseService.validateFranchiseAccess', () => {
  it('rejects a membership whose role is not allowed', async () => {
    const { service } = makeService({ role: 'viewer' });

    await expect(
      service.validateFranchiseAccess('u-1', 'f-1', ['franchise_owner']),
    ).rejects.toThrow(ForbiddenException);
  });

  it('only counts active memberships', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });

    await service.validateFranchiseAccess('u-1', 'f-1', ['franchise_owner']);

    expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-1', franchiseId: 'f-1', status: 'active' },
    });
  });
});
