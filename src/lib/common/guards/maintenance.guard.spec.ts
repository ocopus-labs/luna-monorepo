import { ServiceUnavailableException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { MaintenanceGuard, isMaintenanceExempt } from './maintenance.guard';

function ctx(url: string): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ url }) }),
  } as unknown as ExecutionContext;
}

function guard(maintenance: boolean): MaintenanceGuard {
  const prisma = {
    platformSetting: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ value: maintenance ? 'true' : 'false' }),
    },
  } as unknown as PrismaService;
  return new MaintenanceGuard(prisma);
}

describe('isMaintenanceExempt', () => {
  it.each([
    '/api/auth/sign-in/email',
    // IDT-29: the real admin prefix. The old check (/api/admin) never matched,
    // so the maintenance toggle itself was blocked.
    '/api/v1/admin/settings',
    '/api/v1/admin',
    '/webhook/razorpay/biz-1',
    '/health',
    '/health/live',
    '/health/ready?full=1',
  ])('lets %s through', (url) => {
    expect(isMaintenanceExempt(url)).toBe(true);
  });

  it.each([
    '/api/v1/business/biz-1/orders',
    '/api/admin/settings', // legacy shape; not a real route
    '/api/v1/administrator', // prefix match must be segment-aware
    '/healthy',
    '/ping', // the maintenance page polls this to detect recovery
    '/api/customer-auth/me',
  ])('blocks %s', (url) => {
    expect(isMaintenanceExempt(url)).toBe(false);
  });
});

describe('MaintenanceGuard', () => {
  it('returns 503 for a normal route while maintenance is on', async () => {
    await expect(
      guard(true).canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('keeps the admin API reachable so maintenance can be switched off', async () => {
    await expect(
      guard(true).canActivate(ctx('/api/v1/admin/settings')),
    ).resolves.toBe(true);
  });

  it('keeps liveness and readiness probes up during maintenance', async () => {
    const g = guard(true);
    await expect(g.canActivate(ctx('/health/live'))).resolves.toBe(true);
    await expect(g.canActivate(ctx('/health/ready'))).resolves.toBe(true);
  });

  it('lets everything through when maintenance is off', async () => {
    await expect(
      guard(false).canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).resolves.toBe(true);
  });
});
