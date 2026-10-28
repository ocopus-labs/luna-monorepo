import { Logger } from '@nestjs/common';
import {
  BillingWebhookService,
  type DodoEventPayload,
} from './billing-webhook.service';
import { SubscriptionService } from './subscription.service';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * Dodo webhook handling for per-business billing (platform-admin brief §5,
 * BE-PA-05/06/07/13/14/19/34). Money path: mandatory tests, including
 * replay, out-of-order delivery and "a cancelled plan never comes back".
 */
const T0 = new Date('2026-10-20T10:00:00Z');
const at = (minutes: number) =>
  new Date(T0.getTime() + minutes * 60_000).toISOString();

function subEvent(
  type: string,
  minutes: number,
  data: Record<string, unknown> = {},
): DodoEventPayload {
  return {
    business_id: 'dodo-biz',
    type,
    timestamp: at(minutes),
    data: {
      payload_type: 'Subscription',
      subscription_id: 'sub_1',
      product_id: 'pdt_pro',
      status: 'active',
      customer: { customer_id: 'cus_1' },
      metadata: {
        restaurant_id: 'biz-1',
        billing_user_id: 'u-owner',
        plan_slug: 'pro',
      },
      previous_billing_date: '2026-10-20T00:00:00Z',
      next_billing_date: '2026-11-20T00:00:00Z',
      recurring_pre_tax_amount: 249900,
      currency: 'INR',
      subscription_period_interval: 'Month',
      cancel_at_next_billing_date: false,
      ...data,
    },
  };
}

function setup(
  opts: { freeRow?: boolean; trial?: boolean } = { freeRow: true },
) {
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, PLANS.pro, PLANS.enterprise],
    business: [
      seedBusiness('biz-1', 'u-owner', {
        enabledFeatures: ['pos', 'orders', 'kds'],
      }),
    ],
    subscription: opts.trial
      ? [
          {
            id: 'trial-row',
            businessId: 'biz-1',
            billingUserId: 'u-owner',
            planId: 'plan-pro',
            status: 'trialing',
            source: 'trial',
            trialEnd: new Date('2026-10-30'),
            createdAt: T0,
          },
        ]
      : opts.freeRow
        ? [
            {
              id: 'free-row',
              businessId: 'biz-1',
              billingUserId: 'u-owner',
              planId: 'plan-free',
              status: 'active',
              source: 'free',
              taxId: '27AAAAA0000A1Z5',
              createdAt: T0,
            },
          ]
        : [],
    trialGrant: opts.trial
      ? [
          {
            ownerUserId: 'u-owner',
            businessId: 'biz-1',
            planId: 'plan-pro',
            startedAt: T0,
            endsAt: new Date('2026-10-30'),
            endedAt: null,
          },
        ]
      : [],
  });
  const lifecycle = new SubscriptionService(db as any, {} as any);
  const settle = { settle: jest.fn() };
  const notices = { notifySubscription: jest.fn().mockResolvedValue('sent') };
  const emitter = { emit: jest.fn() };
  const service = new BillingWebhookService(
    db as any,
    lifecycle,
    settle as any,
    notices as any,
    emitter as any,
  );
  let n = 0;
  const deliver = async (payload: DodoEventPayload, eventId = `evt_${++n}`) => {
    const claim = await service.claim(eventId, payload, new Date());
    if (claim.kind !== 'claimed')
      return claim.kind === 'done' ? claim.status : 'in_flight';
    return service.process(claim.id, T0);
  };
  const live = () =>
    db.tables.subscription.filter((s: any) =>
      ['trialing', 'active', 'past_due', 'on_hold'].includes(s.status),
    );
  const paid = () =>
    db.tables.subscription.find((s: any) => s.dodoSubscriptionId === 'sub_1');
  return { db, service, deliver, live, paid, notices, emitter, settle };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('activation (checkout completed)', () => {
  it('closes the Free row and opens the paid row in one transaction, with MRR and period from billing dates', async () => {
    const t = setup();
    await expect(t.deliver(subEvent('subscription.active', 0))).resolves.toBe(
      'processed',
    );
    expect(t.live()).toHaveLength(1);
    const row = t.paid();
    expect(row).toMatchObject({
      businessId: 'biz-1',
      status: 'active',
      source: 'dodo',
      planId: 'plan-pro',
      recurringAmountPaise: 249900,
      dodoCustomerId: 'cus_1',
      // Billing details carried from the Free row.
      taxId: '27AAAAA0000A1Z5',
    });
    // BE-PA-13: previous/next billing date, not created_at/expires_at.
    expect(row.currentPeriodStart.toISOString()).toBe(
      '2026-10-20T00:00:00.000Z',
    );
    expect(row.currentPeriodEnd.toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(
      t.db.tables.subscription.find((s: any) => s.id === 'free-row').status,
    ).toBe('expired');
    expect(t.db.tables.subscriptionMrrEvent).toEqual([
      expect.objectContaining({
        kind: 'new',
        mrrBeforePaise: 0,
        mrrAfterPaise: 249900,
        businessId: 'biz-1',
      }),
    ]);
    expect(t.db.tables.webhookEvent[0]).toMatchObject({
      status: 'processed',
      businessId: 'biz-1',
    });
  });

  it('trial → paid: the trial row closes and the grant is marked converted', async () => {
    const t = setup({ trial: true });
    await t.deliver(subEvent('subscription.active', 0));
    expect(
      t.db.tables.subscription.find((s: any) => s.id === 'trial-row').status,
    ).toBe('expired');
    expect(t.db.tables.trialGrant[0]).toMatchObject({ endReason: 'converted' });
    expect(t.live()).toHaveLength(1);
  });

  it('matches by Dodo id and metadata.restaurant_id, never by user; no metadata → needs_attention', async () => {
    const t = setup();
    const status = await t.deliver(
      subEvent('subscription.active', 0, { metadata: { user_id: 'u-owner' } }),
    );
    expect(status).toBe('needs_attention');
    expect(t.db.tables.webhookEvent[0].errorMessage).toMatch(/restaurant_id/);
    expect(t.paid()).toBeUndefined();
  });

  it('an unknown product is parked as needs_attention (not silently processed)', async () => {
    const t = setup();
    expect(
      await t.deliver(
        subEvent('subscription.active', 0, { product_id: 'pdt_nope' }),
      ),
    ).toBe('needs_attention');
  });

  it('a second paid subscription for one business is flagged, not overwritten (double billing)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    const second = subEvent('subscription.active', 5, {
      subscription_id: 'sub_2',
    });
    expect(await t.deliver(second)).toBe('needs_attention');
    expect(t.paid().status).toBe('active');
    expect(
      t.db.tables.subscription.find(
        (s: any) => s.dodoSubscriptionId === 'sub_2',
      ),
    ).toBeUndefined();
  });
});

describe('idempotency and ordering', () => {
  it('a replayed delivery (same webhook id) does not run the handler again', async () => {
    const t = setup();
    const p = subEvent('subscription.active', 0);
    await t.deliver(p, 'evt_same');
    const rowsBefore = t.db.tables.subscription.length;
    await expect(t.deliver(p, 'evt_same')).resolves.toBe('processed');
    expect(t.db.tables.subscription.length).toBe(rowsBefore);
    expect(t.db.tables.subscriptionMrrEvent).toHaveLength(1);
  });

  it('two identical deliveries racing: one claim wins, the other is in flight (409)', async () => {
    const t = setup();
    const p = subEvent('subscription.active', 0);
    const first = await t.service.claim('evt_race', p, new Date());
    const second = await t.service.claim('evt_race', p, new Date());
    expect(first.kind).toBe('claimed');
    expect(second.kind).toBe('in_flight');
  });

  it('a claim abandoned for 5 minutes can be taken over', async () => {
    const t = setup();
    const p = subEvent('subscription.active', 0);
    const now = new Date();
    await t.service.claim('evt_dead', p, now);
    const later = new Date(now.getTime() + 6 * 60_000);
    expect((await t.service.claim('evt_dead', p, later)).kind).toBe('claimed');
  });

  it('an older event than the last applied one is stale and changes nothing', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver(
      subEvent('subscription.cancelled', 10, { status: 'cancelled' }),
    );
    const before = { ...t.paid() };
    expect(
      await t.deliver(
        subEvent('subscription.past_due', 5, { status: 'past_due' }),
      ),
    ).toBe('stale');
    expect(t.paid().status).toBe(before.status);
  });

  it('a late "active" after "cancelled" never revives the plan (BE-PA-07)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver(
      subEvent('subscription.cancelled', 10, { status: 'cancelled' }),
    );
    // Even with a newer timestamp (a redelivery stamped later).
    expect(await t.deliver(subEvent('subscription.active', 20))).toBe('stale');
    expect(t.paid().status).toBe('canceled');
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0].source).toBe('free');
  });
});

describe('§4 transitions', () => {
  async function paid(t = setup()) {
    await t.deliver(subEvent('subscription.active', 0));
    return t;
  }

  it('renewed advances the period and keeps the plan', async () => {
    const t = await paid();
    await t.deliver(
      subEvent('subscription.renewed', 1, {
        previous_billing_date: '2026-11-20T00:00:00Z',
        next_billing_date: '2026-12-20T00:00:00Z',
      }),
    );
    expect(t.paid().currentPeriodEnd.toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
    expect(t.paid().status).toBe('active');
  });

  it("the owner's own cancel survives the `updated` webhook (BE-PA-06)", async () => {
    const t = await paid();
    t.paid().cancelAtPeriodEnd = true; // set by POST cancel after Dodo's 200
    await t.deliver(
      subEvent('subscription.updated', 1, {
        cancel_at_next_billing_date: true,
      }),
    );
    expect(t.paid()).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: true,
    });
  });

  it('`updated` maps Dodo status explicitly: on_hold is on hold, never "activate"', async () => {
    const t = await paid();
    await t.deliver(subEvent('subscription.updated', 1, { status: 'on_hold' }));
    expect(t.paid().status).toBe('on_hold');
  });

  it('past due → on hold → recovered: grace dates, Free tier with read-only extras, then restored', async () => {
    const t = await paid();
    await t.deliver(
      subEvent('subscription.past_due', 1, {
        status: 'past_due',
        past_due_ends_at: '2026-10-27T10:00:00Z',
      }),
    );
    expect(t.paid()).toMatchObject({ status: 'past_due' });
    expect(t.paid().pastDueEndsAt.toISOString()).toBe(
      '2026-10-27T10:00:00.000Z',
    );
    expect(t.notices.notifySubscription).toHaveBeenCalledWith(
      'payment_failed',
      t.paid().id,
    );
    // MRR still counts past due (at risk).
    expect(t.db.tables.subscriptionMrrEvent).toHaveLength(1);

    await t.deliver(subEvent('subscription.on_hold', 2, { status: 'on_hold' }));
    expect(t.paid().status).toBe('on_hold');
    // KDS (PRO) is over the Free tier: read-only grace opens.
    expect(t.db.tables.business[0].featureGraceExpiresAt).toBeInstanceOf(Date);
    expect(t.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'churn',
      mrrAfterPaise: 0,
    });

    await t.deliver(subEvent('subscription.active', 3));
    expect(t.paid()).toMatchObject({ status: 'active', pastDueEndsAt: null });
    expect(t.db.tables.business[0].featureGraceExpiresAt).toBeNull();
    expect(t.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'reactivation',
      mrrAfterPaise: 249900,
    });
  });

  it('past due without past_due_ends_at falls back to the configured grace', async () => {
    const t = await paid();
    await t.deliver(
      subEvent('subscription.past_due', 1, { status: 'past_due' }),
    );
    expect(t.paid().pastDueEndsAt.getTime() - T0.getTime()).toBe(
      7 * 86_400_000,
    );
  });

  it('a scheduled cancel executed by Dodo keeps the plan until the period ends (no Free row yet)', async () => {
    const t = await paid();
    t.paid().cancelAtPeriodEnd = true;
    await t.deliver(
      subEvent('subscription.cancelled', 1, { status: 'cancelled' }),
    );
    expect(t.paid()).toMatchObject({
      status: 'canceled',
      cancelAtPeriodEnd: false,
      endedAt: null,
    });
    expect(t.live()).toHaveLength(0);
  });

  it('an immediate cancel drops the business to Free now', async () => {
    const t = await paid();
    await t.deliver(
      subEvent('subscription.cancelled', 1, { status: 'cancelled' }),
    );
    expect(t.live()).toEqual([
      expect.objectContaining({ source: 'free', status: 'active' }),
    ]);
  });

  it('expired → Free row, MRR churn', async () => {
    const t = await paid();
    await t.deliver(subEvent('subscription.expired', 1, { status: 'expired' }));
    expect(t.paid().status).toBe('expired');
    expect(t.live()[0].source).toBe('free');
    expect(t.db.tables.subscriptionMrrEvent.at(-1).kind).toBe('churn');
  });

  it('upgrade: the local plan changes only on plan_changed; expansion recorded', async () => {
    const t = await paid();
    await t.deliver(
      subEvent('subscription.plan_changed', 1, {
        product_id: 'pdt_ent',
        recurring_pre_tax_amount: 849900,
      }),
    );
    expect(t.paid().planId).toBe('plan-ent');
    expect(t.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'expansion',
      mrrAfterPaise: 849900,
    });
    expect(t.emitter.emit).toHaveBeenCalledWith(
      'subscription.plan_changed',
      expect.objectContaining({ businessId: 'biz-1', isUpgrade: true }),
    );
  });

  it('downgrade at effect: pending plan cleared, contraction recorded', async () => {
    const t = setup();
    await t.deliver(
      subEvent('subscription.active', 0, {
        product_id: 'pdt_ent',
        recurring_pre_tax_amount: 849900,
      }),
    );
    t.paid().pendingPlanId = 'plan-pro';
    await t.deliver(
      subEvent('subscription.plan_changed', 1, {
        product_id: 'pdt_pro',
        recurring_pre_tax_amount: 249900,
      }),
    );
    expect(t.paid()).toMatchObject({ planId: 'plan-pro', pendingPlanId: null });
    expect(t.db.tables.subscriptionMrrEvent.at(-1).kind).toBe('contraction');
  });

  it('an initial mandate failure before activation is recorded, nothing changes', async () => {
    const t = setup();
    expect(
      await t.deliver(subEvent('subscription.failed', 0, { status: 'failed' })),
    ).toBe('processed');
    expect(t.live()[0].source).toBe('free');
  });

  it("an event for a subscription we don't know is needs_attention", async () => {
    const t = setup();
    expect(
      await t.deliver(
        subEvent('subscription.renewed', 0, {
          subscription_id: 'sub_x',
          status: 'pending',
        }),
      ),
    ).toBe('needs_attention');
  });

  it('unknown event types are ignored', async () => {
    const t = setup();
    expect(
      await t.deliver({
        type: 'license_key.created',
        timestamp: at(0),
        data: {},
      }),
    ).toBe('ignored');
  });
});

describe('payments and refunds ledger', () => {
  const payment = (
    type: string,
    minutes: number,
    extra: Record<string, unknown> = {},
  ): DodoEventPayload => ({
    type,
    timestamp: at(minutes),
    data: {
      payload_type: 'Payment',
      payment_id: 'pay_1',
      subscription_id: 'sub_1',
      total_amount: 294882,
      tax: 44982,
      currency: 'INR',
      invoice_url: 'https://dodo.test/inv/1',
      created_at: at(minutes),
      metadata: { restaurant_id: 'biz-1' },
      ...extra,
    },
  });

  it('mirrors a payment once (replay-safe) with invoice and tax in paise', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver(payment('payment.succeeded', 1));
    await t.deliver(payment('payment.succeeded', 1), 'evt_dup_other_id');
    expect(t.db.tables.subscriptionPayment).toHaveLength(1);
    expect(t.db.tables.subscriptionPayment[0]).toMatchObject({
      businessId: 'biz-1',
      subscriptionId: t.paid().id,
      amountPaise: 294882,
      taxPaise: 44982,
      status: 'succeeded',
      invoiceUrl: 'https://dodo.test/inv/1',
    });
  });

  it('a payment arriving before the activation is linked once the row exists', async () => {
    const t = setup();
    await t.deliver(payment('payment.succeeded', 0));
    expect(t.db.tables.subscriptionPayment[0].subscriptionId).toBeNull();
    await t.deliver(subEvent('subscription.active', 1));
    expect(t.db.tables.subscriptionPayment[0].subscriptionId).toBe(t.paid().id);
  });

  it('a late failure after success does not overwrite it', async () => {
    const t = setup();
    await t.deliver(payment('payment.succeeded', 0));
    expect(await t.deliver(payment('payment.failed', 1))).toBe('stale');
    expect(t.db.tables.subscriptionPayment[0].status).toBe('succeeded');
  });

  it('refunds accumulate, clamp at the charge, and leave the plan alone (BE-PA-19)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver(payment('payment.succeeded', 1));
    await t.deliver({
      type: 'refund.succeeded',
      timestamp: at(2),
      data: { refund_id: 'r1', payment_id: 'pay_1', amount: 100000 },
    });
    await t.deliver({
      type: 'refund.succeeded',
      timestamp: at(3),
      data: { refund_id: 'r2', payment_id: 'pay_1', amount: 999999 },
    });
    expect(t.db.tables.subscriptionPayment[0].refundedPaise).toBe(294882);
    expect(t.paid().status).toBe('active');
  });

  it('customer order payments go to order settlement, not the billing ledger', async () => {
    const t = setup();
    await t.deliver(
      payment('payment.succeeded', 0, {
        subscription_id: null,
        metadata: { payment_type: 'customer_order', order_id: 'o1' },
      }),
    );
    expect(t.settle.settle).toHaveBeenCalled();
    expect(t.db.tables.subscriptionPayment).toHaveLength(0);
  });
});

describe('failures and retries', () => {
  it('a transient error records failed with a next attempt, rethrows (→ 500), and rolls the state back', async () => {
    const t = setup();
    const boom = new Error('connect ETIMEDOUT');
    const original = t.db.subscription.create;
    t.db.subscription.create = jest.fn().mockRejectedValueOnce(boom);
    const claim = await t.service.claim(
      'evt_t',
      subEvent('subscription.active', 0),
      new Date(),
    );
    await expect(t.service.process((claim as any).id, T0)).rejects.toThrow(
      'ETIMEDOUT',
    );
    const ev = t.db.tables.webhookEvent[0];
    expect(ev.status).toBe('failed');
    expect(ev.nextAttemptAt).toBeInstanceOf(Date);
    // Rolled back: the Free row is still live, no paid row.
    expect(t.live()[0].id).toBe('free-row');

    // The retry re-runs the handler from the stored payload.
    t.db.subscription.create = original;
    expect(await t.service.reclaim(ev.id)).toBe(true);
    await expect(t.service.process(ev.id, T0)).resolves.toBe('processed');
    expect(t.paid().status).toBe('active');
    expect(ev.attempts).toBe(2);
  });

  it('a failed event is reclaimable by redelivery too, and only once at a time', async () => {
    const t = setup();
    t.db.subscription.create = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'));
    const p = subEvent('subscription.active', 0);
    await t.deliver(p, 'evt_r').catch(() => undefined);
    const again = await t.service.claim('evt_r', p, new Date());
    expect(again.kind).toBe('claimed');
    expect((await t.service.claim('evt_r', p, new Date())).kind).toBe(
      'in_flight',
    );
  });

  it('CH-4c: reclaim claims through the caller transaction when given one', async () => {
    const t = setup();
    const tx = {
      webhookEvent: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const own = jest.spyOn(t.db.webhookEvent, 'updateMany');
    await expect(
      t.service.reclaim('wh-x', { force: true, tx: tx as never }),
    ).resolves.toBe(true);
    expect(tx.webhookEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'wh-x' }),
        data: { status: 'processing', attempts: { increment: 1 } },
      }),
    );
    expect(own).not.toHaveBeenCalled();
  });

  it('after the last attempt the event is parked as needs_attention', async () => {
    const t = setup();
    t.db.subscription.create = jest
      .fn()
      .mockRejectedValue(new Error('timeout'));
    const claim = await t.service.claim(
      'evt_x',
      subEvent('subscription.active', 0),
      new Date(),
    );
    t.db.tables.webhookEvent[0].attempts = 8;
    await expect(t.service.process((claim as any).id, T0)).resolves.toBe(
      'needs_attention',
    );
    expect(t.db.tables.webhookEvent[0].errorMessage).toMatch(
      /Retries exhausted/,
    );
  });
});

describe('money-path review fixes', () => {
  it('cancelled then updated(cancelled): the paid period is kept (P0-1)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    t.paid().cancelAtPeriodEnd = true;
    await t.deliver(
      subEvent('subscription.cancelled', 1, {
        status: 'cancelled',
        cancel_at_next_billing_date: true,
      }),
    );
    await t.deliver(
      subEvent('subscription.updated', 2, {
        status: 'cancelled',
        cancel_at_next_billing_date: false,
      }),
    );
    expect(t.paid()).toMatchObject({ status: 'canceled', endedAt: null });
    expect(t.live()).toHaveLength(0); // still paid until the period ends
  });

  it('a late event for an old subscription leaves the new one live (P0-1)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver(
      subEvent('subscription.cancelled', 1, { status: 'cancelled' }),
    );
    // The owner subscribes again: sub_2.
    await t.deliver(
      subEvent('subscription.active', 2, { subscription_id: 'sub_2' }),
    );
    const second = () =>
      t.db.tables.subscription.find(
        (s: any) => s.dodoSubscriptionId === 'sub_2',
      );
    expect(second().status).toBe('active');
    // Late deliveries for sub_1, stamped later.
    await t.deliver(subEvent('subscription.expired', 3, { status: 'expired' }));
    await t.deliver(subEvent('subscription.updated', 4, { status: 'expired' }));
    expect(second().status).toBe('active');
    expect(t.live()).toEqual([
      expect.objectContaining({ dodoSubscriptionId: 'sub_2' }),
    ]);
  });

  it('a scheduled-cancel period ends when Dodo sends expired: Free row opens once', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    t.paid().cancelAtPeriodEnd = true;
    await t.deliver(
      subEvent('subscription.cancelled', 1, { status: 'cancelled' }),
    );
    await t.deliver(subEvent('subscription.expired', 2, { status: 'expired' }));
    expect(t.paid().endedAt).toBeInstanceOf(Date);
    expect(t.live()).toEqual([expect.objectContaining({ source: 'free' })]);
  });

  it("a plan_changed that arrives after a newer event still ends on Dodo's product (P1-4)", async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    // Dodo applied the upgrade at t=1; the renewed at t=2 arrives first.
    await t.deliver(
      subEvent('subscription.renewed', 2, {
        product_id: 'pdt_ent',
        recurring_pre_tax_amount: 849900,
      }),
    );
    expect(
      await t.deliver(
        subEvent('subscription.plan_changed', 1, { product_id: 'pdt_ent' }),
      ),
    ).toBe('stale');
    expect(t.paid().planId).toBe('plan-ent');
    expect(t.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'expansion',
    });
  });

  it('two partial refunds both land; one refund id under two webhook ids counts once (P1-2)', async () => {
    const t = setup();
    await t.deliver(subEvent('subscription.active', 0));
    await t.deliver({
      type: 'payment.succeeded',
      timestamp: at(1),
      data: {
        payment_id: 'pay_1',
        subscription_id: 'sub_1',
        total_amount: 294882,
        tax: 44982,
        created_at: at(1),
      },
    });
    const refund = (id: string, amount: number, minutes: number) => ({
      type: 'refund.succeeded',
      timestamp: at(minutes),
      data: {
        refund_id: id,
        payment_id: 'pay_1',
        amount,
        created_at: at(minutes),
      },
    });
    await Promise.all([
      t.deliver(refund('r1', 10000, 2)),
      t.deliver(refund('r2', 20000, 3)),
    ]);
    await t.deliver(refund('r1', 10000, 2), 'evt_dup_refund');
    expect(t.db.tables.subscriptionRefund).toHaveLength(2);
    expect(t.db.tables.subscriptionPayment[0].refundedPaise).toBe(30000);
  });

  it('a claim taken over by another worker is not applied twice (fence)', async () => {
    const t = setup();
    const p = subEvent('subscription.active', 0);
    const first = await t.service.claim(
      'evt_f',
      p,
      new Date(Date.now() - 10 * 60_000),
    );
    // Stalled > 5 min: a second worker takes it over (attempts → 2).
    const second = await t.service.claim('evt_f', p, new Date());
    expect(second.kind).toBe('claimed');
    await expect(t.service.process((second as any).id, T0)).resolves.toBe(
      'processed',
    );
    // The first worker wakes up: its claim (attempts = 1) is gone.
    t.db.tables.webhookEvent[0].status = 'processing';
    t.db.tables.webhookEvent[0].attempts = 2;
    const stale = { ...t.db.tables.webhookEvent[0], attempts: 1 };
    t.db.webhookEvent.findUnique = jest.fn().mockResolvedValueOnce(stale);
    await expect(t.service.process((first as any).id, T0)).resolves.toBe(
      'processing',
    );
    expect(
      t.db.tables.subscription.filter(
        (s: any) => s.dodoSubscriptionId === 'sub_1',
      ),
    ).toHaveLength(1);
  });

  it('a failure after commit (cache, email) does not re-run a committed event', async () => {
    const t = setup();
    t.notices.notifySubscription.mockRejectedValue(new Error('smtp'));
    await t.deliver(subEvent('subscription.active', 0));
    await expect(
      t.deliver(subEvent('subscription.past_due', 1, { status: 'past_due' })),
    ).resolves.toBe('processed');
    expect(t.db.tables.webhookEvent.at(-1).status).toBe('processed');
  });
});

describe('our GST invoice on a captured payment (BE-INV-06/07)', () => {
  const { PlatformInvoiceIssueError } = jest.requireActual(
    '../platform-invoice',
  ) as typeof import('../platform-invoice');
  const { CreditNoteError } = jest.requireActual(
    'src/lib/billing',
  ) as typeof import('src/lib/billing');

  function withInvoices(gatewayKind: 'fake' | 'dodo') {
    const base = setup();
    const invoices = {
      issueInvoiceForPayment: jest.fn(async () => ({
        id: 'inv-1',
        emailedAt: null,
      })),
      issueCreditNoteForRefund: jest.fn(async () => ({
        id: 'cn-1',
        emailedAt: null,
      })),
    };
    const notices = {
      notifySubscription: jest.fn(),
      notifyInvoice: jest.fn().mockResolvedValue('suppressed'),
    };
    const service = new BillingWebhookService(
      base.db as any,
      new SubscriptionService(base.db as any, {} as any),
      { settle: jest.fn() } as any,
      notices as any,
      { emit: jest.fn() } as any,
      { kind: gatewayKind, issuesOwnInvoices: gatewayKind === 'fake' } as any,
      invoices as any,
    );
    let n = 0;
    const deliver = async (payload: DodoEventPayload) => {
      const claim = await service.claim(`inv_evt_${++n}`, payload, new Date());
      if (claim.kind !== 'claimed') return claim.kind;
      return service.process(claim.id, T0);
    };
    return { ...base, invoices, notices, deliver };
  }

  const fakePayment = (business = 'fake'): DodoEventPayload => ({
    business_id: business,
    type: 'payment.succeeded',
    timestamp: at(1),
    data: {
      payload_type: 'Payment',
      payment_id: 'fake_pay_1',
      subscription_id: 'sub_1',
      product_id: 'pdt_pro',
      total_amount: 294882,
      tax: 44982,
      currency: 'INR',
      created_at: at(1),
      previous_billing_date: '2026-10-20T00:00:00Z',
      next_billing_date: '2026-11-20T00:00:00Z',
      subscription_period_interval: 'Month',
      metadata: { restaurant_id: 'biz-1' },
    },
  });

  it('issues inside the payment transaction for the fake gateway, then emails it', async () => {
    const t = withInvoices('fake');
    await expect(t.deliver(fakePayment())).resolves.toBe('processed');
    const pay = t.db.tables.subscriptionPayment[0];
    expect(pay).toMatchObject({
      gateway: 'fake',
      gatewayPaymentId: 'fake_pay_1',
    });
    expect(t.invoices.issueInvoiceForPayment).toHaveBeenCalledWith(
      expect.anything(),
      pay.id,
      expect.objectContaining({
        planId: 'plan-pro',
        interval: 'month',
        supplyFrom: new Date('2026-10-20T00:00:00Z'),
        supplyTo: new Date('2026-11-20T00:00:00Z'),
      }),
    );
    expect(t.notices.notifyInvoice).toHaveBeenCalledWith('inv-1');
  });

  it('never invoices a Dodo charge (Dodo is merchant of record), even with the fake on', async () => {
    const t = withInvoices('fake');
    await t.deliver(fakePayment('dodo-biz'));
    expect(t.db.tables.subscriptionPayment[0].gateway).toBe('dodo');
    expect(t.invoices.issueInvoiceForPayment).not.toHaveBeenCalled();
    const d = withInvoices('dodo');
    await d.deliver(fakePayment('dodo-biz'));
    expect(d.invoices.issueInvoiceForPayment).not.toHaveBeenCalled();
    expect(d.notices.notifyInvoice).not.toHaveBeenCalled();
  });

  it('a failed issue rolls the payment back and needs attention', async () => {
    const t = withInvoices('fake');
    t.invoices.issueInvoiceForPayment.mockRejectedValueOnce(
      new PlatformInvoiceIssueError('seller config incomplete'),
    );
    await expect(t.deliver(fakePayment())).resolves.toBe('needs_attention');
    expect(t.db.tables.subscriptionPayment).toHaveLength(0);
    expect(t.notices.notifyInvoice).not.toHaveBeenCalled();
  });

  it('records who invoices at capture: a later MoR flip never invoices a Dodo charge', async () => {
    const prev = process.env.DODO_MERCHANT_OF_RECORD;
    try {
      const d = withInvoices('dodo');
      await d.deliver(fakePayment('dodo-biz'));
      expect(d.db.tables.subscriptionPayment[0].invoicedBy).toBe('gateway');
      process.env.DODO_MERCHANT_OF_RECORD = 'false';
      // A replay of the same charge under another webhook id.
      await d.deliver(fakePayment('dodo-biz'));
      expect(d.db.tables.subscriptionPayment[0].invoicedBy).toBe('gateway');
      expect(d.invoices.issueInvoiceForPayment).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.DODO_MERCHANT_OF_RECORD;
      else process.env.DODO_MERCHANT_OF_RECORD = prev;
    }
  });

  it('a replay with another amount than the invoiced charge needs attention', async () => {
    const t = withInvoices('fake');
    await t.deliver(fakePayment());
    const replay = fakePayment();
    replay.data.total_amount = 100;
    await expect(t.deliver(replay)).resolves.toBe('needs_attention');
    expect(t.db.tables.subscriptionPayment[0].amountPaise).toBe(294882);
  });

  it('a refund of a parked capture waits for it instead of being ignored', async () => {
    const t = withInvoices('fake');
    t.invoices.issueInvoiceForPayment.mockRejectedValueOnce(
      new PlatformInvoiceIssueError('billing details unusable'),
    );
    await expect(t.deliver(fakePayment())).resolves.toBe('needs_attention');
    const parked = t.db.tables.webhookEvent.find(
      (e: any) => e.status === 'needs_attention',
    );
    // The fake db can't evaluate a JSON path; answer like Postgres would.
    const findFirst = t.db.webhookEvent.findFirst;
    t.db.webhookEvent.findFirst = jest.fn(async (args: any) =>
      args?.where?.payload?.equals === 'fake_pay_1'
        ? { id: parked.id }
        : findFirst(args),
    );
    await expect(
      t.deliver({
        type: 'refund.succeeded',
        timestamp: at(2),
        data: { refund_id: 'r1', payment_id: 'fake_pay_1', amount: 10000 },
      }),
    ).rejects.toThrow('refund waits for its payment');
    const refundEvent = t.db.tables.webhookEvent.find(
      (e: any) => e.eventType === 'refund.succeeded',
    );
    expect(refundEvent.status).toBe('failed');
    expect(refundEvent.nextAttemptAt).not.toBeNull();
  });

  it('a refund of an invoiced payment gets a credit note; a closed window still books the refund', async () => {
    const t = withInvoices('fake');
    await t.deliver(fakePayment());
    await t.deliver({
      type: 'refund.succeeded',
      timestamp: at(2),
      data: { refund_id: 'r1', payment_id: 'fake_pay_1', amount: 10000 },
    });
    expect(t.invoices.issueCreditNoteForRefund).toHaveBeenCalledWith(
      expect.anything(),
      t.db.tables.subscriptionRefund[0].id,
    );
    expect(t.notices.notifyInvoice).toHaveBeenLastCalledWith('cn-1');

    t.invoices.issueCreditNoteForRefund.mockRejectedValueOnce(
      new CreditNoteError('WINDOW_CLOSED', 'closed'),
    );
    await expect(
      t.deliver({
        type: 'refund.succeeded',
        timestamp: at(3),
        data: { refund_id: 'r2', payment_id: 'fake_pay_1', amount: 5000 },
      }),
    ).resolves.toBe('processed');
    expect(t.db.tables.subscriptionRefund).toHaveLength(2);
    expect(t.db.tables.subscriptionPayment[0].refundedPaise).toBe(15000);
  });
});
