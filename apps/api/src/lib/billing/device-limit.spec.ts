import { ConflictException } from '@nestjs/common';
import {
  assertDeviceLimit,
  checkDeviceLimitIn,
  deviceLimitRefusal,
  lockBusinessDevices,
} from './device-limit';

/** A Prisma stub whose entitlement resolves to `plan` (no row = Free). */
function db(opts: {
  devices: number;
  maxDevices?: number | null;
  grants?: string[];
}) {
  const row =
    opts.maxDevices === undefined || opts.maxDevices === null
      ? []
      : [
          {
            id: 'sub-1',
            status: 'active',
            source: 'razorpay',
            trialEnd: null,
            compUntil: null,
            pastDueEndsAt: null,
            cancelAtPeriodEnd: false,
            currentPeriodEnd: null,
            dodoSubscriptionId: null,
            razorpaySubscriptionId: 'rzp',
            plan: {
              id: 'p',
              slug: opts.maxDevices === 3 ? 'starter' : 'growth',
              displayName: 'Plan',
              maxTeamMembers: -1,
              maxOrdersPerMonth: -1,
              aiMessagesPerPeriod: 0,
              aiTrialMessages: 0,
              maxDevices: opts.maxDevices,
            },
            pendingPlan: null,
          },
        ];
  return {
    subscription: { findMany: jest.fn(() => Promise.resolve(row)) },
    subscriptionPlan: {
      findUnique: jest.fn(() => Promise.resolve(null)),
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
    businessFeatureGrant: {
      findMany: jest.fn(() =>
        Promise.resolve(
          (opts.grants ?? []).map((slug) => ({ slug, expiresAt: null })),
        ),
      ),
    },
    device: { count: jest.fn(() => Promise.resolve(opts.devices)) },
  };
}

describe('device limit (pricing v3 §3.12)', () => {
  it('Free: the first device fits, the second is DEVICE_LIMIT {used, limit}', async () => {
    await expect(
      checkDeviceLimitIn(db({ devices: 0 }) as never, 'b-1'),
    ).resolves.toEqual({
      allowed: true,
      used: 0,
      limit: 1,
    });
    const e = await assertDeviceLimit(db({ devices: 1 }) as never, 'b-1').catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.getResponse()).toMatchObject({
      code: 'DEVICE_LIMIT',
      used: 1,
      limit: 1,
      details: { used: 1, limit: 1 },
    });
  });

  it('Starter 3; Growth and up unlimited', async () => {
    await expect(
      checkDeviceLimitIn(db({ devices: 3, maxDevices: 3 }) as never, 'b-1'),
    ).resolves.toMatchObject({
      allowed: false,
      limit: 3,
    });
    await expect(
      checkDeviceLimitIn(db({ devices: 2, maxDevices: 3 }) as never, 'b-1'),
    ).resolves.toMatchObject({
      allowed: true,
    });
    await expect(
      checkDeviceLimitIn(db({ devices: 40, maxDevices: -1 }) as never, 'b-1'),
    ).resolves.toEqual({
      allowed: true,
      used: 40,
      limit: -1,
    });
  });

  it('counts only this business, shared, not revoked; refuses an empty id', async () => {
    const d = db({ devices: 0 });
    await checkDeviceLimitIn(d as never, 'b-1');
    expect(d.device.count).toHaveBeenCalledWith({
      where: { restaurantId: 'b-1', kind: 'shared', revokedAt: null },
    });
    await expect(checkDeviceLimitIn(d as never, '')).rejects.toThrow();
  });

  it('the lock is transaction-scoped and per business', async () => {
    const tx = { $executeRaw: jest.fn(() => Promise.resolve(1)) };
    await lockBusinessDevices(tx as never, 'b-1');
    const [strings, key] = tx.$executeRaw.mock.calls[0] as unknown as [
      string[],
      string,
    ];
    expect(strings.join('?')).toContain('pg_advisory_xact_lock');
    expect(key).toBe('devices:b-1');
  });

  it('the refusal message names counts, never a plan', () => {
    const body = deviceLimitRefusal({
      allowed: false,
      used: 3,
      limit: 3,
    }).getResponse() as { message: string };
    expect(body.message).toContain('3 paired devices');
  });
});
