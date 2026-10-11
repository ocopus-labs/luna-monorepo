import {
  churnBetween,
  movementBetween,
  mrrAt,
  replayLedger,
} from 'src/lib/billing/metrics';
jest.mock('src/modules/tax', () => ({
  validateRegistrationNumber: jest.requireActual(
    'src/modules/tax/utils/tax-validators',
  ).validateRegistrationNumber,
}));

import { Logger } from '@nestjs/common';
import { BusinessBillingService } from './business-billing.service';
import { SubscriptionService } from './subscription.service';
import { PlanService } from './plan.service';
import type { BillingGateway } from './billing-gateway';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * Admin billing actions (platform-admin brief §4 step 15, BE-PA-10) through
 * a mocked Dodo. Money path: they go through the owner's billing service,
 * Dodo answers before anything local changes, a reason is required, and
 * every action writes a tenant and a platform audit row. Never a raw status
 * or period write.
 */
const NOW = new Date('2026-10-20T10:00:00Z');
const ADMIN = { adminId: 'u-admin', ipAddress: '10.0.0.9', userAgent: 'jest' };
const REASON = 'Owner asked support to cancel by phone';

function gateway(): jest.Mocked<BillingGateway> {
  return {
    kind: 'fake',
    createSubscriptionCheckout: jest.fn(),
    changePlan: jest.fn().mockResolvedValue(undefined),
    cancelScheduledChange: jest.fn().mockResolvedValue(undefined),
    setCancelAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
    cancelNow: jest.fn().mockResolvedValue(undefined),
    describeProduct: jest.fn(),
    updateBillingDetails: jest.fn(),
    updateMetadata: jest.fn(),
    getSubscription: jest.fn().mockResolvedValue({
      scheduledChange: {
        productId: 'pdt_pro',
        effectiveAt: '2026-11-20T00:00:00Z',
      },
    }),
    createPortalSession: jest.fn(),
  } as any;
}

function setup(
  row: Record<string, unknown>,
  extra: Record<string, any[]> = {},
) {
  const db = createFakeBillingDb({
    subscriptionPlan: [
      PLANS.free,
      PLANS.pro,
      PLANS.enterprise,
      {
        ...PLANS.enterprise,
        id: 'plan-ent-private',
        slug: 'enterprise-v2',
        dodoProductId: 'pdt_ent2',
        isPublic: false,
      },
    ],
    restaurant: [seedBusiness('biz-1', 'u-owner')],
    subscription: [
      {
        id: 'row-1',
        restaurantId: 'biz-1',
        // Paid by a previous owner: an admin may act anyway (no payer check).
        billingUserId: 'u-previous-owner',
        status: 'active',
        createdAt: new Date('2026-10-01T00:00:00Z'),
        currentPeriodEnd: null,
        currency: 'INR',
        billingInterval: 'month',
        ...row,
      },
    ],
    ...extra,
  });
  const gw = gateway();
  const cache = { get: jest.fn(), set: jest.fn() };
  const plans = new PlanService(db as any, cache as any);
  const lifecycle = new SubscriptionService(db as any, plans);
  const service = new BusinessBillingService(
    db as any,
    plans,
    lifecycle,
    gw,
    {} as any,
  );
  return { db, gw, service };
}

const paid = (over: Record<string, unknown> = {}) => ({
  planId: 'plan-pro',
  source: 'dodo',
  dodoSubscriptionId: 'sub_1',
  dodoCustomerId: 'cus_1',
  recurringAmountPaise: 249900,
  currentPeriodStart: new Date('2026-10-01T00:00:00Z'),
  currentPeriodEnd: new Date('2026-11-01T00:00:00Z'),
  ...over,
});

const live = (db: any) =>
  db.tables.subscription.filter((r: any) =>
    ['trialing', 'active', 'past_due', 'on_hold'].includes(r.status),
  );
const platformRows = (db: any) => db.tables.platformAuditLog;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('admin cancel', () => {
  it('period_end: Dodo first, then cancelAtPeriodEnd, audited with the reason', async () => {
    const t = setup(paid());
    await expect(
      t.service.adminCancel('row-1', 'period_end', REASON, ADMIN, NOW),
    ).resolves.toEqual({ status: 'active', cancelAtPeriodEnd: true });
    expect(t.gw.setCancelAtPeriodEnd).toHaveBeenCalledWith('sub_1', true);
    const row = t.db.tables.subscription.find((r: any) => r.id === 'row-1');
    // Still active (the plan runs to period end): no raw status write.
    expect(row).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(platformRows(t.db)).toEqual([
      expect.objectContaining({
        actorUserId: 'u-admin',
        action: 'admin.billing.cancel_scheduled',
        targetType: 'subscription',
        targetId: 'row-1',
        restaurantId: 'biz-1',
        reason: REASON,
      }),
    ]);
    expect(t.db.tables.auditLog).toEqual([
      expect.objectContaining({
        restaurantId: 'biz-1',
        userId: 'u-admin',
        action: 'billing.cancel_scheduled',
        details: expect.objectContaining({ byPlatformAdmin: true }),
      }),
    ]);
  });

  it('immediate: Dodo cancels now, the row closes and Free opens, MRR churns', async () => {
    const t = setup(paid(), {
      subscriptionMrrEvent: [
        {
          id: 'mrr-0',
          restaurantId: 'biz-1',
          subscriptionId: 'row-1',
          kind: 'new',
          mrrBeforePaise: 0,
          mrrAfterPaise: 249900,
          occurredAt: new Date('2026-10-01T00:00:00Z'),
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    await t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW);
    expect(t.gw.cancelNow).toHaveBeenCalledWith('sub_1');
    expect(t.gw.setCancelAtPeriodEnd).not.toHaveBeenCalled();
    const old = t.db.tables.subscription.find((r: any) => r.id === 'row-1');
    expect(old).toMatchObject({ status: 'canceled', cancelAtPeriodEnd: false });
    // Invariant: cancelAtPeriodEnd never coexists with canceled.
    expect(old.cancelAtPeriodEnd).toBe(false);
    expect(live(t.db)).toEqual([
      expect.objectContaining({ source: 'free', planId: 'plan-free' }),
    ]);
    expect(t.db.tables.subscriptionMrrEvent[1]).toEqual(
      expect.objectContaining({
        restaurantId: 'biz-1',
        kind: 'churn',
        mrrBeforePaise: 249900,
        mrrAfterPaise: 0,
        cause: 'admin.cancel_immediate',
      }),
    );
    expect(platformRows(t.db)[0]).toMatchObject({
      action: 'admin.billing.cancel_immediate',
      reason: REASON,
    });
  });

  it('a Dodo failure changes nothing locally and writes no audit row', async () => {
    const t = setup(paid());
    t.gw.cancelNow.mockRejectedValueOnce(
      Object.assign(new Error('x'), { status: 500 }),
    );
    await expect(
      t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'BILLING_PROVIDER_ERROR' } });
    expect(t.db.tables.subscription).toHaveLength(1);
    expect(t.db.tables.subscription[0]).toMatchObject({ status: 'active' });
    expect(platformRows(t.db)).toHaveLength(0);
  });

  it('a reason is required', async () => {
    const t = setup(paid());
    await expect(
      t.service.adminCancel('row-1', 'period_end', '  ', ADMIN, NOW),
    ).rejects.toMatchObject({ response: { details: { field: 'reason' } } });
    expect(t.gw.setCancelAtPeriodEnd).not.toHaveBeenCalled();
  });

  it('an admin comp has no Dodo call: immediate ends it now, period_end is refused', async () => {
    const t = setup({
      planId: 'plan-pro',
      source: 'admin',
      compUntil: new Date('2026-12-01T00:00:00Z'),
    });
    await expect(
      t.service.adminCancel('row-1', 'period_end', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ status: 400 });
    await t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW);
    expect(t.gw.cancelNow).not.toHaveBeenCalled();
    expect(live(t.db)).toEqual([expect.objectContaining({ source: 'free' })]);
  });

  it('Free has nothing to cancel', async () => {
    const t = setup({ planId: 'plan-free', source: 'free' });
    await expect(
      t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'NO_PAID_SUBSCRIPTION' } });
  });

  it('an ended row is refused (act on the live row)', async () => {
    const t = setup(paid({ status: 'canceled' }));
    await expect(
      t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'NO_PAID_SUBSCRIPTION' } });
    expect(t.gw.cancelNow).not.toHaveBeenCalled();
  });
});

describe('admin change plan', () => {
  it('upgrade: Dodo prorated now; the local plan waits for plan_changed', async () => {
    const t = setup(paid());
    await expect(
      t.service.adminChangePlan('row-1', 'enterprise', REASON, ADMIN, NOW),
    ).resolves.toEqual({ status: 'changed', effectiveAt: NOW });
    expect(t.gw.changePlan).toHaveBeenCalledWith(
      'sub_1',
      'pdt_ent',
      'immediately',
    );
    expect(t.db.tables.subscription[0].planId).toBe('plan-pro');
    expect(platformRows(t.db)[0]).toMatchObject({
      action: 'admin.billing.plan_upgrade_requested',
      reason: REASON,
      after: { fromPlan: 'pro', toPlan: 'enterprise' },
    });
  });

  it('may target a private version (moving subscribers to v2, D22)', async () => {
    const t = setup(paid());
    await t.service.adminChangePlan(
      'row-1',
      'enterprise-v2',
      REASON,
      ADMIN,
      NOW,
    );
    expect(t.gw.changePlan).toHaveBeenCalledWith(
      'sub_1',
      'pdt_ent2',
      'immediately',
    );
  });

  it('downgrade: scheduled at the next billing date, stored after Dodo answered', async () => {
    const t = setup(paid({ planId: 'plan-ent' }));
    await expect(
      t.service.adminChangePlan('row-1', 'pro', REASON, ADMIN, NOW),
    ).resolves.toMatchObject({ status: 'scheduled' });
    expect(t.gw.changePlan).toHaveBeenCalledWith(
      'sub_1',
      'pdt_pro',
      'next_billing_date',
    );
    expect(t.db.tables.subscription[0]).toMatchObject({
      planId: 'plan-ent',
      pendingPlanId: 'plan-pro',
    });
  });

  it('the owner rules hold: past due is refused, the same plan is refused', async () => {
    const pastDue = setup(paid({ status: 'past_due' }));
    await expect(
      pastDue.service.adminChangePlan(
        'row-1',
        'enterprise',
        REASON,
        ADMIN,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_PAST_DUE' } });
    const same = setup(paid());
    await expect(
      same.service.adminChangePlan('row-1', 'pro', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'SAME_PLAN' } });
    expect(pastDue.gw.changePlan).not.toHaveBeenCalled();
    expect(same.gw.changePlan).not.toHaveBeenCalled();
  });

  it('a comp row has no Dodo plan to change', async () => {
    const t = setup({
      planId: 'plan-pro',
      source: 'comp',
      compUntil: new Date('2026-12-01'),
    });
    await expect(
      t.service.adminChangePlan('row-1', 'enterprise', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'NO_PAID_SUBSCRIPTION' } });
  });
});

describe('admin extend trial', () => {
  const trial = (over: Record<string, unknown> = {}) => ({
    planId: 'plan-pro',
    source: 'trial',
    status: 'trialing',
    trialStart: new Date('2026-10-15T10:00:00Z'),
    trialEnd: new Date('2026-10-29T10:00:00Z'),
    ...over,
  });

  it('moves trial_end once, app-side only, and records it', async () => {
    const t = setup(trial(), {
      trialGrant: [
        {
          ownerUserId: 'u-owner',
          restaurantId: 'biz-1',
          planId: 'plan-pro',
          startedAt: new Date('2026-10-15T10:00:00Z'),
          endsAt: new Date('2026-10-29T10:00:00Z'),
          endedAt: null,
        },
      ],
    });
    const r = await t.service.adminExtendTrial('row-1', 7, REASON, ADMIN, NOW);
    expect(r.trialEndsAt.toISOString()).toBe('2026-11-05T10:00:00.000Z');
    expect(t.db.tables.subscription[0]).toMatchObject({
      status: 'trialing',
      trialEnd: r.trialEndsAt,
      metadata: { trialExtended: true },
    });
    expect(t.db.tables.trialGrant[0].endsAt).toEqual(r.trialEndsAt);
    expect(
      Object.values(t.gw).filter((f: any) => f?.mock?.calls?.length),
    ).toHaveLength(0);
    await expect(
      t.service.adminExtendTrial('row-1', 1, REASON, ADMIN, NOW),
    ).rejects.toMatchObject({
      response: {
        code: 'TRIAL_EXTENSION_INVALID',
        details: { reason: 'already_extended' },
      },
    });
  });

  it('never past 30 days in total', async () => {
    const t = setup(trial());
    await expect(
      t.service.adminExtendTrial('row-1', 16, REASON, ADMIN, NOW),
    ).resolves.toBeDefined();
    const u = setup(trial({ trialEnd: new Date('2026-10-30T10:00:00Z') }));
    await expect(
      u.service.adminExtendTrial('row-1', 16, REASON, ADMIN, NOW),
    ).rejects.toMatchObject({
      response: {
        code: 'TRIAL_EXTENSION_INVALID',
        details: { reason: 'too_long' },
      },
    });
  });

  it('only a trialing row', async () => {
    const t = setup(paid());
    await expect(
      t.service.adminExtendTrial('row-1', 3, REASON, ADMIN, NOW),
    ).rejects.toMatchObject({
      response: {
        code: 'TRIAL_EXTENSION_INVALID',
        details: { reason: 'not_trialing' },
      },
    });
  });
});

describe('admin comp', () => {
  it('closes the Free row and opens an admin comp until the date (no Dodo)', async () => {
    const t = setup({ planId: 'plan-free', source: 'free' });
    const until = new Date('2026-12-31T18:30:00Z');
    const r = await t.service.adminComp(
      'row-1',
      { planSlug: 'pro', until },
      REASON,
      ADMIN,
      NOW,
    );
    expect(live(t.db)).toEqual([
      expect.objectContaining({
        id: r.subscriptionId,
        source: 'admin',
        planId: 'plan-pro',
        compUntil: until,
        billingUserId: 'u-previous-owner',
      }),
    ]);
    expect(
      t.db.tables.subscription.find((x: any) => x.id === 'row-1'),
    ).toMatchObject({
      status: 'canceled',
    });
    expect(platformRows(t.db)[0]).toMatchObject({
      action: 'admin.billing.comp',
      targetId: r.subscriptionId,
      reason: REASON,
    });
  });

  it('refused while Dodo bills the business', async () => {
    const t = setup(paid());
    await expect(
      t.service.adminComp(
        'row-1',
        { planSlug: 'enterprise', until: new Date('2026-12-01') },
        REASON,
        ADMIN,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'ALREADY_SUBSCRIBED' } });
  });

  it('the end must be in the future and at most a year away', async () => {
    const t = setup({ planId: 'plan-free', source: 'free' });
    for (const until of [new Date('2026-10-01'), new Date('2028-01-01')]) {
      await expect(
        t.service.adminComp(
          'row-1',
          { planSlug: 'pro', until },
          REASON,
          ADMIN,
          NOW,
        ),
      ).rejects.toMatchObject({ response: { code: 'COMP_INVALID' } });
    }
    await expect(
      t.service.adminComp(
        'row-1',
        { planSlug: 'free', until: new Date('2026-12-01') },
        REASON,
        ADMIN,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'COMP_INVALID' } });
  });
});

describe('movePlan (restaurant_id NOT NULL: no swap through NULL)', () => {
  const COMP_UNTIL = new Date('2026-11-01T00:00:00Z');
  function moveWorld() {
    const db = createFakeBillingDb({
      subscriptionPlan: [PLANS.free, PLANS.pro, PLANS.enterprise],
      restaurant: [
        seedBusiness('biz-1', 'u-owner'),
        seedBusiness('biz-2', 'u-owner'),
      ],
      subscription: [
        {
          id: 'paid',
          restaurantId: 'biz-1',
          billingUserId: 'u-owner',
          planId: 'plan-pro',
          status: 'active',
          source: 'dodo',
          dodoSubscriptionId: 'sub_1',
          currency: 'INR',
          billingInterval: 'month',
          metadata: { migratedPrimary: true },
          createdAt: new Date('2026-10-01'),
        },
        {
          id: 'comp',
          restaurantId: 'biz-2',
          billingUserId: 'u-owner',
          planId: 'plan-pro',
          status: 'active',
          source: 'comp',
          compUntil: COMP_UNTIL,
          currency: 'INR',
          billingInterval: 'month',
          createdAt: new Date('2026-10-01'),
        },
      ],
    });
    const gw = gateway();
    const cache = { get: jest.fn(), set: jest.fn() };
    const plans = new PlanService(db as any, cache as any);
    const lifecycle = new SubscriptionService(db as any, plans);
    const service = new BusinessBillingService(
      db as any,
      plans,
      lifecycle,
      gw,
      {} as any,
    );
    return { db, gw, service };
  }
  const liveOf = (db: any, biz: string) =>
    db.tables.subscription.filter(
      (r: any) =>
        r.restaurantId === biz &&
        ['trialing', 'active', 'past_due', 'on_hold'].includes(r.status),
    );

  it('moves the paid row, closes the target comp, opens a comp on the old business', async () => {
    const t = moveWorld();
    await expect(t.service.movePlan('u-owner', 'biz-2', NOW)).resolves.toEqual({
      primaryBusinessId: 'biz-2',
    });
    expect(t.gw.updateMetadata).toHaveBeenCalledWith('sub_1', {
      restaurant_id: 'biz-2',
      billing_user_id: 'u-owner',
    });
    const comp = t.db.tables.subscription.find((r: any) => r.id === 'comp');
    expect(comp).toMatchObject({ status: 'canceled', endedAt: NOW });
    expect(liveOf(t.db, 'biz-2')).toEqual([
      expect.objectContaining({
        id: 'paid',
        source: 'dodo',
        dodoSubscriptionId: 'sub_1',
      }),
    ]);
    expect(liveOf(t.db, 'biz-1')).toEqual([
      expect.objectContaining({
        source: 'comp',
        planId: 'plan-pro',
        compUntil: COMP_UNTIL,
        billingInterval: 'month',
        currency: 'INR',
      }),
    ]);
    // Never a row without a business.
    expect(t.db.tables.subscription.every((r: any) => !!r.restaurantId)).toBe(
      true,
    );
  });

  it('moves the MRR with the subscription: a tagged pair, no churn left behind', async () => {
    const t = moveWorld();
    const paid = t.db.tables.subscription.find((r: any) => r.id === 'paid');
    paid.recurringAmountPaise = 99900;
    t.db.tables.subscriptionMrrEvent.push({
      id: 'm0',
      restaurantId: 'biz-1',
      subscriptionId: 'paid',
      kind: 'new',
      mrrBeforePaise: 0,
      mrrAfterPaise: 99900,
      currency: 'INR',
      occurredAt: new Date('2026-10-01'),
      createdAt: new Date('2026-10-01'),
      cause: 'backfill',
      backfill: true,
    });
    await t.service.movePlan('u-owner', 'biz-2', NOW);
    const moved = t.db.tables.subscriptionMrrEvent.filter(
      (e: any) => e.cause === 'billing.plan_moved',
    );
    expect(moved).toEqual([
      expect.objectContaining({
        restaurantId: 'biz-1',
        subscriptionId: 'paid',
        mrrBeforePaise: 99900,
        mrrAfterPaise: 0,
        occurredAt: NOW,
      }),
      expect.objectContaining({
        restaurantId: 'biz-2',
        subscriptionId: 'paid',
        mrrBeforePaise: 0,
        mrrAfterPaise: 99900,
        occurredAt: NOW,
      }),
    ]);
    // The metrics read the pair as a transfer: MRR and paying count unchanged.
    const r = replayLedger(t.db.tables.subscriptionMrrEvent as never);
    const after = new Date(NOW.getTime() + 1);
    expect(mrrAt(r, after)).toEqual({ mrrPaise: 99900, payingBusinesses: 1 });
    const mv = movementBetween(r, new Date('2026-10-02'), after);
    expect(mv).toMatchObject({ churn: 0, new: 0, transfers: 0, netNew: 0 });
    expect(churnBetween(r, new Date('2026-10-02'), after).churned).toEqual([]);
  });

  it('the pair nets to zero even when the row and the ledger disagree', async () => {
    const t = moveWorld();
    const paid = t.db.tables.subscription.find((r: any) => r.id === 'paid');
    // The row says 1,499 but the ledger last recorded 999.
    paid.recurringAmountPaise = 149900;
    t.db.tables.subscriptionMrrEvent.push({
      id: 'm0',
      restaurantId: 'biz-1',
      subscriptionId: 'paid',
      kind: 'new',
      mrrBeforePaise: 0,
      mrrAfterPaise: 99900,
      currency: 'INR',
      occurredAt: new Date('2026-10-01'),
      createdAt: new Date('2026-10-01'),
      cause: 'backfill',
      backfill: true,
    });
    await t.service.movePlan('u-owner', 'biz-2', NOW);
    const r = replayLedger(t.db.tables.subscriptionMrrEvent as never);
    const mv = movementBetween(
      r,
      new Date('2026-10-02'),
      new Date(NOW.getTime() + 1),
    );
    expect(mv.transfers).toBe(0);
    expect(mv.netNew).toBe(0);
  });

  it('only once', async () => {
    const t = moveWorld();
    await t.service.movePlan('u-owner', 'biz-2', NOW);
    await expect(
      t.service.movePlan('u-owner', 'biz-1', NOW),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_ALREADY_MOVED' },
    });
  });

  it('a Dodo metadata failure changes nothing locally', async () => {
    const t = moveWorld();
    t.gw.updateMetadata.mockRejectedValueOnce(
      Object.assign(new Error('x'), { status: 502 }),
    );
    await expect(
      t.service.movePlan('u-owner', 'biz-2', NOW),
    ).rejects.toMatchObject({
      response: { code: 'BILLING_PROVIDER_ERROR' },
    });
    expect(
      t.db.tables.subscription.find((r: any) => r.id === 'paid').restaurantId,
    ).toBe('biz-1');
    expect(
      t.db.tables.subscription.find((r: any) => r.id === 'comp').status,
    ).toBe('active');
    expect(t.db.tables.subscription).toHaveLength(2);
  });
});

describe('admin cancel/comp from a trial', () => {
  const trialRow = {
    planId: 'plan-pro',
    source: 'trial',
    status: 'trialing',
    trialStart: new Date('2026-10-15T10:00:00Z'),
    trialEnd: new Date('2026-10-29T10:00:00Z'),
  };
  const grant = {
    trialGrant: [
      {
        ownerUserId: 'u-owner',
        restaurantId: 'biz-1',
        planId: 'plan-pro',
        startedAt: new Date('2026-10-15T10:00:00Z'),
        endsAt: new Date('2026-10-29T10:00:00Z'),
        endedAt: null,
      },
    ],
  };

  it('immediate cancel of a trial expires it, ends the grant, opens Free', async () => {
    const t = setup(trialRow, grant);
    await t.service.adminCancel('row-1', 'immediate', REASON, ADMIN, NOW);
    expect(
      t.db.tables.subscription.find((r: any) => r.id === 'row-1').status,
    ).toBe('expired');
    expect(t.db.tables.trialGrant[0]).toMatchObject({
      endedAt: NOW,
      endReason: 'admin_cancel',
    });
    expect(live(t.db)).toEqual([expect.objectContaining({ source: 'free' })]);
    expect(t.gw.cancelNow).not.toHaveBeenCalled();
  });

  it('a comp from a trial ends the trial grant', async () => {
    const t = setup(trialRow, grant);
    await t.service.adminComp(
      'row-1',
      { planSlug: 'enterprise', until: new Date('2026-12-01') },
      REASON,
      ADMIN,
      NOW,
    );
    expect(
      t.db.tables.subscription.find((r: any) => r.id === 'row-1').status,
    ).toBe('expired');
    expect(t.db.tables.trialGrant[0]).toMatchObject({
      endReason: 'admin_comp',
    });
    expect(live(t.db)).toEqual([
      expect.objectContaining({ source: 'admin', planId: 'plan-ent' }),
    ]);
  });

  it('a plan in another currency is refused', async () => {
    const t = setup(paid({ currency: 'USD' }));
    await expect(
      t.service.adminChangePlan('row-1', 'enterprise', REASON, ADMIN, NOW),
    ).rejects.toMatchObject({ response: { code: 'PLAN_NOT_PURCHASABLE' } });
    expect(t.gw.changePlan).not.toHaveBeenCalled();
  });
});
