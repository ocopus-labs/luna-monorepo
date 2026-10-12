/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call -- hand-built Prisma mocks are untyped */
// Who may do what with guest calls (restroiq-gaps-brief §2, D-WC-3): STAFF
// and up acknowledge and resolve, MANAGER+ mute and mark as prank, an
// ACCOUNTANT does none of it; everything is behind `qr-ordering` (D-WC-8).
// The roles are enforced by BusinessAccessGuard from this metadata.
jest.mock('./service-request.service', () => ({
  ServiceRequestService: class ServiceRequestService {},
  parseStatusFilter: jest.requireActual('./service-request.service')
    .parseStatusFilter,
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));

import 'reflect-metadata';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { BUSINESS_FEATURE_KEY } from 'src/lib/common/decorators/require-business-feature.decorator';
import { BusinessAccessGuard } from 'src/lib/common/guards/business-access.guard';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { ServiceRequestController } from './service-request.controller';
import { ServiceRequestPublicController } from './service-request-public.controller';

const proto = ServiceRequestController.prototype as unknown as Record<
  string,
  () => unknown
>;
const roles = (method: string): string[] =>
  Reflect.getMetadata(BUSINESS_ROLES_KEY, proto[method]) as string[];

const FLOOR_ROUTES = ['list', 'acknowledge', 'resolve'];
const MANAGER_ROUTES = ['spam', 'mute', 'unmute'];

describe('ServiceRequestController roles', () => {
  it('is gated on qr-ordering', () => {
    expect(
      Reflect.getMetadata(BUSINESS_FEATURE_KEY, ServiceRequestController),
    ).toEqual(['qr-ordering']);
  });

  it.each(FLOOR_ROUTES)('%s: STAFF and up, never ACCOUNTANT', (m) => {
    expect(roles(m)).toEqual(
      expect.arrayContaining([
        USER_ROLES.STAFF,
        USER_ROLES.MANAGER,
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.FRANCHISE_OWNER,
      ]),
    );
    expect(roles(m)).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it.each(MANAGER_ROUTES)('%s: MANAGER and up only', (m) => {
    expect(roles(m)).toContain(USER_ROLES.MANAGER);
    expect(roles(m)).not.toContain(USER_ROLES.STAFF);
    expect(roles(m)).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  // The guard itself, on the real metadata: an ACCOUNTANT member is 403
  // ROLE_REQUIRED on every route, a STAFF member on the manager ones.
  async function guardFor(role: string, method: string) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
      businessUser: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'bu-1', role, permissions: [] }),
      },
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          franchiseId: null,
          status: 'active',
          enabledFeatures: ['qr-ordering'],
          featureGraceExpiresAt: null,
        }),
      },
      franchise: { findUnique: jest.fn() },
      franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
      subscription: { findMany: jest.fn().mockResolvedValue([]) },
      subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const cache = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn(),
    };
    const guard = new BusinessAccessGuard(
      new Reflector(),
      prisma as any,
      cache as any,
    );
    const request = { params: { businessId: 'b-1' }, user: { id: 'u-1' } };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => proto[method],
      getClass: () => ServiceRequestController,
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }

  it.each([...FLOOR_ROUTES, ...MANAGER_ROUTES])(
    'ACCOUNTANT is 403 on %s',
    async (m) => {
      const err = await guardFor(USER_ROLES.ACCOUNTANT, m).catch((e) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect(err.getResponse()).toMatchObject({ code: 'ROLE_REQUIRED' });
    },
  );

  it.each(MANAGER_ROUTES)('STAFF is 403 on %s', async (m) => {
    await expect(guardFor(USER_ROLES.STAFF, m)).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
  });

  it.each(FLOOR_ROUTES)('STAFF passes on %s', async (m) => {
    await expect(guardFor(USER_ROLES.STAFF, m)).resolves.toBe(true);
  });

  it.each(MANAGER_ROUTES)('MANAGER passes on %s', async (m) => {
    await expect(guardFor(USER_ROLES.MANAGER, m)).resolves.toBe(true);
  });
});

describe('ServiceRequestPublicController', () => {
  it('every route is public and per-IP throttled', () => {
    const p = ServiceRequestPublicController.prototype as unknown as Record<
      string,
      () => unknown
    >;
    for (const m of ['list', 'create', 'cancel']) {
      const keys = Reflect.getMetadataKeys(p[m]);
      expect(keys).toEqual(expect.arrayContaining(['PUBLIC']));
      expect(keys.some((k) => String(k).startsWith('THROTTLER:LIMIT'))).toBe(
        true,
      );
    }
  });
});
