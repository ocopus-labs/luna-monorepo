import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PLANS_V3_DESCRIPTIONS,
  PLANS_V3_LIMITS,
  planV3Changes,
  syncPlansV3,
} from './plans-v3';

/** Pricing v3 §2.3 / PLANS §10: devices 1 / 3 / unlimited, Growth 50 AI. */
const row = (slug: string, over: Record<string, unknown> = {}) => ({
  id: `plan-${slug}`,
  slug,
  status: 'active',
  maxDevices: -1,
  campaignEmailsPerPeriod: 0,
  aiMessagesPerPeriod: 0,
  ...over,
});

describe('PLANS_V3_LIMITS', () => {
  it('matches the approved table', () => {
    expect(PLANS_V3_LIMITS.free.maxDevices).toBe(1);
    expect(PLANS_V3_LIMITS.starter.maxDevices).toBe(3);
    expect(PLANS_V3_LIMITS.growth).toEqual({
      maxDevices: -1,
      campaignEmailsPerPeriod: 0,
      aiMessagesPerPeriod: 50,
    });
    expect(PLANS_V3_LIMITS.pro.campaignEmailsPerPeriod).toBe(2000);
    expect(PLANS_V3_LIMITS.enterprise.campaignEmailsPerPeriod).toBe(-1);
  });

  it('the seed repeats the same limits and descriptions (it compiles on its own)', () => {
    const seed = readFileSync(
      join(__dirname, '../../../prisma/seed.ts'),
      'utf8',
    );
    for (const [slug, limits] of Object.entries(PLANS_V3_LIMITS)) {
      const block = new RegExp(
        `${slug}: \\{\\s*description:\\s*'([^']*)',\\s*maxDevices: (-?\\d+),\\s*campaignEmailsPerPeriod: (-?\\d+),`,
      ).exec(seed);
      expect(block).not.toBeNull();
      expect(block![1]).toBe(PLANS_V3_DESCRIPTIONS[slug]);
      expect(Number(block![2])).toBe(limits.maxDevices);
      expect(Number(block![3])).toBe(limits.campaignEmailsPerPeriod);
    }
    expect(seed).not.toMatch(/maxLocations/);
  });
});

describe('planV3Changes', () => {
  it('only the fields that differ, for every active version of a family', () => {
    expect(planV3Changes(row('free'))).toEqual({ maxDevices: 1 });
    expect(planV3Changes(row('starter-v2'))).toEqual({ maxDevices: 3 });
    expect(planV3Changes(row('growth', { aiMessagesPerPeriod: 0 }))).toEqual({
      aiMessagesPerPeriod: 50,
    });
    expect(planV3Changes(row('pro'))).toEqual({ campaignEmailsPerPeriod: 2000 });
    expect(planV3Changes(row('pro', { campaignEmailsPerPeriod: 2000 }))).toBeNull();
  });

  it('leaves archived rows and unknown families alone; Pro AI is not touched', () => {
    expect(planV3Changes(row('free', { status: 'archived' }))).toBeNull();
    expect(planV3Changes(row('custom-deal'))).toBeNull();
    expect(
      planV3Changes(row('pro', { campaignEmailsPerPeriod: 2000, aiMessagesPerPeriod: 1000 })),
    ).toBeNull();
  });
});

describe('syncPlansV3', () => {
  function db(rows: ReturnType<typeof row>[]) {
    const tx = {
      subscriptionPlan: {
        update: jest.fn(async ({ where, data }: any) => {
          Object.assign(rows.find((r) => r.id === where.id)!, data);
        }),
      },
      platformAuditLog: { create: jest.fn() },
    };
    return {
      tx,
      prisma: {
        subscriptionPlan: {
          findMany: jest.fn(async () => rows.map((r) => ({ ...r }))),
          update: jest.fn(),
        },
        platformAuditLog: { create: jest.fn() },
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      },
    };
  }

  it('applies the limits with an audit row each, and is idempotent', async () => {
    const rows = [row('free'), row('starter'), row('growth'), row('pro'), row('enterprise')];
    const { prisma, tx } = db(rows);
    const first = await syncPlansV3(prisma as never);
    expect(first.changed.map((c) => c.slug)).toEqual([
      'free',
      'starter',
      'growth',
      'pro',
      'enterprise',
    ]);
    expect(rows.find((r) => r.slug === 'free')!.maxDevices).toBe(1);
    expect(rows.find((r) => r.slug === 'growth')!.aiMessagesPerPeriod).toBe(50);
    expect(tx.platformAuditLog.create).toHaveBeenCalledTimes(5);
    expect(tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'plan.v3_sync',
        targetType: 'plan',
        targetId: 'plan-free',
        actorUserId: null,
      }),
    });
    const second = await syncPlansV3(prisma as never);
    expect(second.changed).toEqual([]);
  });

  it('a dry run writes nothing', async () => {
    const rows = [row('free')];
    const { prisma, tx } = db(rows);
    const r = await syncPlansV3(prisma as never, { dryRun: true });
    expect(r.changed).toEqual([{ slug: 'free', fields: ['maxDevices'] }]);
    expect(tx.subscriptionPlan.update).not.toHaveBeenCalled();
    expect(rows[0].maxDevices).toBe(-1);
  });
});
