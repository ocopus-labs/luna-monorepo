import { HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { signRzpWebhook } from 'src/lib/billing';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../../test/helpers/fake-billing-db';
import { PlanService } from '../plan.service';
import { SubscriptionService } from '../subscription.service';
import { FakeRazorpayGateway } from './fake-razorpay-gateway';
import { RzpBillingWebhookController } from './rzp-billing-webhook.controller';
import {
  RZP_BILLING_PROVIDER,
  RzpBillingWebhookService,
  type RzpEventPayload,
} from './rzp-billing-webhook.service';
import { RzpCheckoutService } from './rzp-checkout.service';

/**
 * Razorpay billing, end to end through the real code (billing-razorpay brief
 * §5.1, §6, BE-RZP-05..10, -17). Money path: mandatory tests.
 *
 * The fake gateway signs every event with the webhook secret; the deliveries
 * go through the real controller (verify → store → 200) and then the real
 * claim → fetch-on-process → apply. Only the GST invoice service is a stub
 * (its own suite covers numbering and tax), so these tests can count how
 * many invoices each charge produces.
 */
const SECRET = 'whsec_current_for_tests_0001';
const PREVIOUS = 'whsec_previous_for_tests_0001';
const NOW = new Date('2026-10-20T10:00:00Z');

// The simulated world (fake gateway events, webhook processing, lapse jobs)
// reads the real clock, while the fixtures (trial ends, periods) sit a few
// days off NOW. Pin the clock to NOW (only Date; timers stay real) so the
// suite doesn't start failing once the calendar passes those fixtures.
beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    advanceTimers: true,
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'queueMicrotask',
      'hrtime',
      'performance',
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

const GROWTH = {
  ...PLANS.pro,
  id: 'plan-growth',
  slug: 'growth',
  name: 'GROWTH',
  displayName: 'Growth',
  priceMonthly: new Prisma.Decimal(699),
  priceYearly: new Prisma.Decimal(6990),
  dodoProductId: null,
  rzpPlanIdMonthly: 'plan_GrowthMonthly01',
  rzpPlanIdYearly: null,
  version: 1,
};

interface Delivery {
  eventId: string;
  rawBody: string;
  signature: string;
}

function world(opts: { trialEnd?: Date | null } = {}) {
  const trial = opts.trialEnd !== undefined && opts.trialEnd !== null;
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, GROWTH],
    business: [
      seedBusiness('biz-1', 'u-owner'),
      seedBusiness('biz-2', 'u-other'),
    ],
    subscription: [
      trial
        ? {
            id: 'row-1',
            businessId: 'biz-1',
            billingUserId: 'u-owner',
            planId: 'plan-growth',
            status: 'trialing',
            source: 'trial',
            trialStart: NOW,
            trialEnd: opts.trialEnd,
            createdAt: NOW,
          }
        : {
            id: 'row-1',
            businessId: 'biz-1',
            billingUserId: 'u-owner',
            planId: 'plan-free',
            status: 'active',
            source: 'free',
            taxId: 'sealed-gstin',
            createdAt: NOW,
          },
      {
        id: 'row-2',
        businessId: 'biz-2',
        billingUserId: 'u-other',
        planId: 'plan-free',
        status: 'active',
        source: 'free',
        createdAt: NOW,
      },
    ],
    trialGrant: trial
      ? [
          {
            ownerUserId: 'u-owner',
            businessId: 'biz-1',
            planId: 'plan-growth',
            startedAt: NOW,
            endsAt: opts.trialEnd,
            endedAt: null,
          },
        ]
      : [],
  });
  const deliveries: Delivery[] = [];
  const gw = new FakeRazorpayGateway(async (d) => {
    deliveries.push(d);
  }, 0);
  const invoiced = new Map<string, { id: string; emailedAt: null }>();
  const invoices = {
    // Idempotent per payment, like the real BE-INV-06.
    issueInvoiceForPayment: jest.fn(async (_tx: unknown, paymentId: string) => {
      const existing = invoiced.get(paymentId);
      if (existing) return { ...existing, emailedAt: new Date() };
      const doc = { id: `inv-${invoiced.size + 1}`, emailedAt: null };
      invoiced.set(paymentId, doc);
      return doc;
    }),
    issueCreditNoteForRefund: jest.fn(async () => ({
      id: 'cn-1',
      emailedAt: null,
    })),
  };
  const notices = {
    notifySubscription: jest.fn().mockResolvedValue('sent'),
    notifyInvoice: jest.fn().mockResolvedValue('sent'),
  };
  const lifecycle = new SubscriptionService(db as any, {} as any);
  const service = new RzpBillingWebhookService(
    db as any,
    lifecycle,
    gw,
    invoices as any,
    notices as any,
    { emit: jest.fn() } as any,
  );
  // The tests drive processing themselves (no setImmediate races).
  jest.spyOn(service, 'processSoon').mockImplementation(() => undefined);
  const cache = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const plans = new PlanService(db as any, cache as any);
  const checkout = new RzpCheckoutService(
    db as any,
    plans,
    lifecycle,
    service,
    gw,
  );
  checkout.onModuleInit();
  const controller = new RzpBillingWebhookController(service);

  const post = (d: Delivery, sig = d.signature) =>
    controller.handle(sig, d.eventId, { rawBody: d.rawBody } as any);

  /** Deliver what the fake has sent (in order, or as given), then process. */
  async function deliverAll(
    order: (ds: Delivery[]) => Delivery[] = (ds) => ds,
  ) {
    await gw.flush();
    const batch = order(deliveries.splice(0));
    for (const d of batch) await post(d);
    return processPending();
  }
  async function processPending() {
    const out: string[] = [];
    for (const e of db.tables.webhookEvent.filter(
      (r: any) => r.status === 'pending' || r.status === 'failed',
    )) {
      if (await service.claim(e.id, NOW)) {
        try {
          out.push(`${e.eventType}:${await service.process(e.id, NOW)}`);
        } catch {
          out.push(`${e.eventType}:failed`);
        }
      }
    }
    return out;
  }
  const rows = (biz = 'biz-1') =>
    db.tables.subscription.filter((s: any) => s.businessId === biz);
  const live = (biz = 'biz-1') =>
    rows(biz).find((s: any) =>
      ['trialing', 'active', 'past_due', 'on_hold'].includes(s.status),
    );
  const paid = () =>
    db.tables.subscription.find((s: any) => s.source === 'razorpay');
  const owner = { id: 'u-owner', email: 'owner@example.com', name: 'Owner' };

  async function subscribe() {
    const res = await checkout.checkout('biz-1', owner, 'growth', 'month', NOW);
    const s = res.razorpay!;
    await checkout.confirm('biz-1', owner, {
      razorpayPaymentId: s.fakeAuthorization!.paymentId,
      razorpaySubscriptionId: s.subscriptionId,
      razorpaySignature: s.fakeAuthorization!.signature,
    });
    return s;
  }

  return {
    db,
    gw,
    service,
    checkout,
    controller,
    deliveries,
    invoices,
    notices,
    post,
    deliverAll,
    processPending,
    rows,
    live,
    paid,
    owner,
    subscribe,
  };
}

const env = { ...process.env };
beforeEach(() => {
  process.env = {
    ...env,
    RZP_BILLING_WEBHOOK_SECRET: SECRET,
    BILLING_GATEWAY: 'fake',
    NODE_ENV: 'test',
  };
  delete process.env.RZP_BILLING_WEBHOOK_SECRET_PREVIOUS;
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...env };
  jest.restoreAllMocks();
});

const statusOf = (e: unknown) =>
  e instanceof HttpException ? e.getStatus() : 0;

describe('POST /webhook/rzp-billing: verify, store, 200 (BE-RZP-08)', () => {
  const body = (event = 'subscription.activated', id = 'sub_00000000000001') =>
    JSON.stringify({
      event,
      payload: { subscription: { entity: { id, notes: { env: 'test' } } } },
      created_at: 1_793_000_000,
    });

  it('a good signature is stored once and answered 200', async () => {
    const w = world();
    const raw = body();
    await expect(
      w.post({
        eventId: 'evt_A',
        rawBody: raw,
        signature: signRzpWebhook(raw, SECRET),
      }),
    ).resolves.toEqual({ received: true, duplicate: false });
    expect(w.db.tables.webhookEvent).toHaveLength(1);
    expect(w.db.tables.webhookEvent[0]).toMatchObject({
      provider: RZP_BILLING_PROVIDER,
      eventId: 'evt_A',
      status: 'pending',
    });
    expect(w.service.processSoon).toHaveBeenCalledTimes(1);
  });

  it('a bad signature is 401 and stores nothing', async () => {
    const w = world();
    const raw = body();
    const err = await w
      .post({
        eventId: 'evt_A',
        rawBody: raw,
        signature: signRzpWebhook(raw, 'not-the-secret'),
      })
      .catch((e) => e);
    expect(statusOf(err)).toBe(401);
    // The body was tampered with after signing: also 401.
    const err2 = await w
      .post({
        eventId: 'evt_B',
        rawBody: raw.replace('activated', 'cancelled'),
        signature: signRzpWebhook(raw, SECRET),
      })
      .catch((e) => e);
    expect(statusOf(err2)).toBe(401);
    expect(w.db.tables.webhookEvent).toHaveLength(0);
  });

  it('the previous secret is accepted during a rotation, and refused without it', async () => {
    const w = world();
    const raw = body();
    const sig = signRzpWebhook(raw, PREVIOUS);
    expect(
      statusOf(
        await w
          .post({ eventId: 'evt_A', rawBody: raw, signature: sig })
          .catch((e) => e),
      ),
    ).toBe(401);
    process.env.RZP_BILLING_WEBHOOK_SECRET_PREVIOUS = PREVIOUS;
    await expect(
      w.post({ eventId: 'evt_A', rawBody: raw, signature: sig }),
    ).resolves.toMatchObject({ received: true });
  });

  it('fails closed without a webhook secret (outside the fake)', async () => {
    const w = world();
    delete process.env.RZP_BILLING_WEBHOOK_SECRET;
    process.env.BILLING_GATEWAY = 'razorpay';
    const raw = body();
    const err = await w
      .post({
        eventId: 'evt_A',
        rawBody: raw,
        signature: signRzpWebhook(raw, SECRET),
      })
      .catch((e) => e);
    expect(statusOf(err)).toBe(401);
  });

  it('no x-razorpay-event-id is 400', async () => {
    const w = world();
    const raw = body();
    const err = await w.controller
      .handle(signRzpWebhook(raw, SECRET), undefined, { rawBody: raw } as any)
      .catch((e) => e);
    expect(statusOf(err)).toBe(400);
  });

  it('a duplicate is 200 and is not processed again', async () => {
    const w = world();
    const raw = body();
    const d = {
      eventId: 'evt_A',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    };
    await w.post(d);
    await expect(w.post(d)).resolves.toEqual({
      received: true,
      duplicate: true,
    });
    expect(w.db.tables.webhookEvent).toHaveLength(1);
    expect(w.service.processSoon).toHaveBeenCalledTimes(1);
  });

  it('a database failure while storing is the only 500', async () => {
    const w = world();
    const raw = body();
    w.db.failNextStore = true;
    const err = await w
      .post({
        eventId: 'evt_A',
        rawBody: raw,
        signature: signRzpWebhook(raw, SECRET),
      })
      .catch((e) => e);
    expect(statusOf(err)).toBe(500);
  });

  it('a processing failure never reaches Razorpay as a non-2xx', async () => {
    const w = world();
    // An event for a subscription nobody knows: processing parks it, the
    // delivery was already 200.
    const raw = body('subscription.activated', 'sub_unknown0000001');
    await expect(
      w.post({
        eventId: 'evt_A',
        rawBody: raw,
        signature: signRzpWebhook(raw, SECRET),
      }),
    ).resolves.toMatchObject({ received: true });
    const out = await w.processPending();
    expect(out[0]).toMatch(/needs_attention/);
  });
});

describe('new subscription from Free (§5.1, §6.4)', () => {
  it('checkout is server-chosen; approval → active Razorpay row, MRR, one payment, one invoice', async () => {
    const w = world();
    const create = jest.spyOn(w.gw, 'createSubscription');
    const s = await w.subscribe();
    expect(s).toMatchObject({
      planSlug: 'growth',
      interval: 'month',
      pricePaise: 69900,
      taxPaise: 12582,
      amountPaise: 82482,
      firstChargeAt: null,
    });
    const input = create.mock.calls[0][0];
    expect(input).toMatchObject({
      planRef: 'plan_GrowthMonthly01',
      totalCount: 120,
      customerNotify: false,
      startAt: null,
    });
    // Notes: ids and slugs only, never PII (Razorpay echoes them).
    expect(input.notes).toEqual({
      restaurant_id: 'biz-1',
      billing_user_id: 'u-owner',
      plan_slug: 'growth',
      plan_version: '1',
      interval: 'month',
      env: 'test',
      kind: 'new',
    });
    expect(JSON.stringify(input.notes)).not.toContain('owner@example.com');

    // The verified confirm alone changes nothing.
    expect(w.paid()).toBeUndefined();
    expect(w.live()).toMatchObject({
      source: 'free',
      pendingRzpSubscriptionId: s.subscriptionId,
    });

    const out = await w.deliverAll();
    expect(out.every((o) => o.endsWith(':processed'))).toBe(true);
    const row = w.paid();
    expect(row).toMatchObject({
      businessId: 'biz-1',
      source: 'razorpay',
      status: 'active',
      razorpaySubscriptionId: s.subscriptionId,
      planId: 'plan-growth',
      recurringAmountPaise: 69900,
      billingInterval: 'month',
      mandateMethod: 'upi',
      mandateMasked: 'UPI · s***@razorpay',
      taxId: 'sealed-gstin',
    });
    expect(w.rows().find((r: any) => r.id === 'row-1')).toMatchObject({
      status: 'expired',
      pendingRzpSubscriptionId: null,
    });
    expect(w.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'new',
    });
    expect(w.db.tables.subscriptionPayment).toHaveLength(1);
    expect(w.db.tables.subscriptionPayment[0]).toMatchObject({
      gateway: 'razorpay',
      invoicedBy: 'ocopus',
      status: 'succeeded',
      amountPaise: 82482,
      subscriptionId: row.id,
    });
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(1);
    expect(w.notices.notifyInvoice).toHaveBeenCalledTimes(1);
  });

  it('replays and a second event for the same charge issue nothing new', async () => {
    const w = world();
    await w.subscribe();
    await w.gw.flush();
    const sent = w.deliveries.splice(0);
    for (const d of sent) await w.post(d);
    await w.processPending();
    // Razorpay redelivers everything (same event ids) …
    for (const d of sent)
      await expect(w.post(d)).resolves.toMatchObject({ duplicate: true });
    // … and the charged event under a new id (a replayed payload).
    const charged = sent.find((d) =>
      d.rawBody.includes('subscription.charged'),
    )!;
    await w.post({ ...charged, eventId: 'evt_replay_charged' });
    await w.processPending();
    expect(w.db.tables.subscriptionPayment).toHaveLength(1);
    expect(
      new Set(w.invoices.issueInvoiceForPayment.mock.calls.map((c) => c[1]))
        .size,
    ).toBe(1);
    expect(w.notices.notifyInvoice).toHaveBeenCalledTimes(1);
    expect(
      w.db.tables.subscription.filter((r: any) => r.source === 'razorpay'),
    ).toHaveLength(1);
  });

  it('out of order: charged before activated converges on the same state', async () => {
    const w = world();
    await w.subscribe();
    const out = await w.deliverAll((ds) => [...ds].reverse());
    expect(out.every((o) => /:(processed)$/.test(o))).toBe(true);
    expect(w.paid()).toMatchObject({ status: 'active', source: 'razorpay' });
    expect(w.db.tables.subscriptionPayment).toHaveLength(1);
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(1);
  });

  it('a payment amount that differs from the invoiced charge is parked, never rewritten', async () => {
    const w = world();
    await w.subscribe();
    await w.deliverAll();
    const stored = w.db.tables.webhookEvent.find(
      (e: any) => e.eventType === 'subscription.charged',
    );
    const charged = JSON.parse(
      JSON.stringify(stored.payload),
    ) as RzpEventPayload;
    charged.payload.payment!.entity.amount = 1;
    const raw = JSON.stringify(charged);
    await w.post({
      eventId: 'evt_tampered',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    const out = await w.processPending();
    expect(out).toEqual(['subscription.charged:needs_attention']);
    expect(w.db.tables.subscriptionPayment[0].amountPaise).toBe(82482);
  });

  it('an invoice that cannot be issued rolls the payment back and parks the event', async () => {
    const { PlatformInvoiceIssueError } = jest.requireActual(
      '../../platform-invoice',
    ) as typeof import('../../platform-invoice');
    const w = world();
    w.invoices.issueInvoiceForPayment.mockRejectedValueOnce(
      new PlatformInvoiceIssueError('seller config incomplete'),
    );
    await w.subscribe();
    await w.gw.flush();
    const sent = w.deliveries.splice(0);
    for (const d of sent) await w.post(d);
    const out = await w.processPending();
    expect(out).toContain('subscription.charged:needs_attention');
    // Activation committed; the charge did not: no payment without its invoice.
    expect(w.db.tables.subscriptionPayment).toHaveLength(0);
  });

  it('a second checkout is refused while one is open; the same plan reuses it', async () => {
    const w = world();
    const first = await w.checkout.checkout(
      'biz-1',
      w.owner,
      'growth',
      'month',
      NOW,
    );
    const again = await w.checkout.checkout(
      'biz-1',
      w.owner,
      'growth',
      'month',
      new Date(NOW.getTime() + 60_000),
    );
    expect(again.razorpay!.subscriptionId).toBe(first.razorpay!.subscriptionId);
    await w.subscribe().catch(() => undefined);
    await w.deliverAll();
    await expect(
      w.checkout.checkout('biz-1', w.owner, 'growth', 'month', NOW),
    ).rejects.toMatchObject({ response: { code: 'ALREADY_SUBSCRIBED' } });
  });

  it('yearly is refused while yearly billing is closed', async () => {
    const w = world();
    await expect(
      w.checkout.checkout('biz-1', w.owner, 'growth', 'year', NOW),
    ).rejects.toMatchObject({ response: { code: 'PLAN_NOT_PURCHASABLE' } });
  });
});

describe('checkout confirm never changes billing state (BE-RZP-06)', () => {
  it('a forged signature is refused and nothing moves', async () => {
    const w = world();
    const res = await w.checkout.checkout(
      'biz-1',
      w.owner,
      'growth',
      'month',
      NOW,
    );
    await expect(
      w.checkout.confirm('biz-1', w.owner, {
        razorpayPaymentId: 'pay_forged000000001',
        razorpaySubscriptionId: res.razorpay!.subscriptionId,
        razorpaySignature: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({
      response: { code: 'CHECKOUT_SIGNATURE_INVALID' },
    });
    await w.gw.flush();
    expect(w.deliveries).toHaveLength(0);
    expect(w.paid()).toBeUndefined();
  });

  it("another business's subscription is not found here (tenant scope)", async () => {
    const w = world();
    const res = await w.checkout.checkout(
      'biz-1',
      w.owner,
      'growth',
      'month',
      NOW,
    );
    const auth = res.razorpay!.fakeAuthorization!;
    await expect(
      w.checkout.confirm(
        'biz-2',
        { id: 'u-other', email: 'o@example.com' },
        {
          razorpayPaymentId: auth.paymentId,
          razorpaySubscriptionId: res.razorpay!.subscriptionId,
          razorpaySignature: auth.signature,
        },
      ),
    ).rejects.toMatchObject({ response: { code: 'CHECKOUT_NOT_FOUND' } });
  });

  it('a valid confirm shows "confirming" until Razorpay says otherwise', async () => {
    const w = world();
    await w.subscribe();
    const state = RzpCheckoutService.stateOf(w.live() as any, NOW);
    expect(state?.checkout).toMatchObject({
      state: 'confirming',
      planSlug: 'growth',
    });
    expect(w.paid()).toBeUndefined();
  });
});

describe('trial conversion: authorise now, charge at trial end (D5)', () => {
  it('≥ 24 h of trial left → start_at = trial end; the trial stays until activation', async () => {
    const trialEnd = new Date('2026-10-30T10:00:00Z');
    const w = world({ trialEnd });
    const create = jest.spyOn(w.gw, 'createSubscription');
    const s = await w.subscribe();
    expect(create.mock.calls[0][0].startAt).toEqual(trialEnd);
    expect(s.firstChargeAt).toEqual(trialEnd);
    await w.deliverAll();
    // Authenticated only: no paid row, no charge, no invoice (the
    // refundable authorisation payment is never ours to invoice).
    expect(w.paid()).toBeUndefined();
    expect(w.live()).toMatchObject({
      status: 'trialing',
      source: 'trial',
      pendingRzpSubscriptionId: s.subscriptionId,
    });
    expect(w.db.tables.subscriptionPayment).toHaveLength(0);
    expect(w.invoices.issueInvoiceForPayment).not.toHaveBeenCalled();
    expect(
      RzpCheckoutService.stateOf(w.live() as any, NOW)?.checkout,
    ).toMatchObject({ state: 'authorized', firstChargeAt: trialEnd });
    // A second checkout can't stack another mandate.
    await expect(
      w.checkout.checkout(
        'biz-1',
        w.owner,
        'growth',
        'month',
        new Date(NOW.getTime() + 3_600_000),
      ),
    ).rejects.toMatchObject({ response: { code: 'ALREADY_SUBSCRIBED' } });

    // Trial end: Razorpay activates and charges.
    await w.gw.advance(s.subscriptionId, 'start', trialEnd);
    await w.deliverAll();
    expect(w.paid()).toMatchObject({ status: 'active', source: 'razorpay' });
    expect(w.db.tables.trialGrant[0]).toMatchObject({ endReason: 'converted' });
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(1);
  });

  it('under 24 h left → no start_at: charged now', async () => {
    const w = world({ trialEnd: new Date('2026-10-21T09:00:00Z') });
    const create = jest.spyOn(w.gw, 'createSubscription');
    await w.subscribe();
    expect(create.mock.calls[0][0].startAt).toBeNull();
    await w.deliverAll();
    expect(w.paid()).toMatchObject({ status: 'active' });
  });

  it('a conversion the owner cancels from the bank before it starts leaves the trial as it is', async () => {
    const w = world({ trialEnd: new Date('2026-10-30T10:00:00Z') });
    const s = await w.subscribe();
    await w.deliverAll();
    await w.gw.advance(s.subscriptionId, 'customer_cancelled');
    await w.deliverAll();
    expect(w.live()).toMatchObject({
      status: 'trialing',
      pendingRzpSubscriptionId: null,
    });
    expect(w.paid()).toBeUndefined();
  });
});

describe('§6.4 state changes on a Razorpay row', () => {
  async function active() {
    const w = world();
    const s = await w.subscribe();
    await w.deliverAll();
    return { w, sub: s.subscriptionId };
  }

  it('pending → past_due with app-side grace, notified once; a repeat keeps the date', async () => {
    const { w, sub } = await active();
    await w.gw.advance(sub, 'payment_failed');
    await w.deliverAll();
    const row = w.paid();
    expect(row.status).toBe('past_due');
    expect(row.pastDueEndsAt.getTime()).toBe(NOW.getTime() + 7 * 86_400_000);
    await w.gw.advance(sub, 'payment_failed');
    await w.deliverAll();
    expect(w.paid().pastDueEndsAt.getTime()).toBe(row.pastDueEndsAt.getTime());
    expect(w.notices.notifySubscription).toHaveBeenCalledTimes(1);
    expect(w.notices.notifySubscription).toHaveBeenCalledWith(
      'payment_failed',
      row.id,
    );
  });

  it('halted → on_hold (MRR churn); activated after halted → active, grace cleared, renewal invoiced', async () => {
    const { w, sub } = await active();
    await w.gw.advance(sub, 'halted');
    await w.deliverAll();
    expect(w.paid().status).toBe('on_hold');
    expect(w.db.tables.subscriptionMrrEvent.at(-1)).toMatchObject({
      kind: 'churn',
    });
    expect(w.notices.notifySubscription).toHaveBeenCalledWith(
      'on_hold',
      w.paid().id,
    );
    await w.gw.advance(sub, 'recovered');
    await w.deliverAll();
    expect(w.paid()).toMatchObject({ status: 'active', pastDueEndsAt: null });
    expect(
      w.db.tables.business.find((r: any) => r.id === 'biz-1')
        .featureGraceExpiresAt,
    ).toBeNull();
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(2);
  });

  it('paused from the UPI app → on_hold', async () => {
    const { w, sub } = await active();
    await w.gw.advance(sub, 'customer_paused');
    await w.deliverAll();
    expect(w.paid().status).toBe('on_hold');
  });

  it('cancelled from the bank or UPI app → kept to the period end, then Free', async () => {
    const { w, sub } = await active();
    const periodEnd = w.paid().currentPeriodEnd;
    await w.gw.advance(sub, 'customer_cancelled');
    await w.deliverAll();
    expect(w.paid()).toMatchObject({ status: 'canceled', endedAt: null });
    expect(w.live()).toBeUndefined();
    const { entitlementKindOf } = jest.requireActual(
      'src/lib/billing',
    ) as typeof import('src/lib/billing');
    expect(entitlementKindOf(w.paid() as any, NOW)).toBe('paid');
    expect(
      entitlementKindOf(w.paid() as any, new Date(periodEnd.getTime() + 1000)),
    ).toBe('free');
  });

  it('a renewal advances the period and is invoiced once', async () => {
    const { w, sub } = await active();
    const first = w.paid().currentPeriodEnd;
    await w.gw.advance(sub, 'renewal');
    await w.deliverAll();
    expect(w.paid().currentPeriodStart).toEqual(first);
    expect(w.db.tables.subscriptionPayment).toHaveLength(2);
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(2);
  });

  it('a charge delivered after a cancel it preceded is invoiced, not flagged', async () => {
    const { w, sub } = await active();
    await w.gw.advance(sub, 'renewal');
    await w.gw.flush();
    const renewal = w.deliveries.splice(0);
    await w.gw.advance(
      sub,
      'customer_cancelled',
      new Date(Date.now() + 60_000),
    );
    await w.deliverAll();
    for (const d of renewal) await w.post(d);
    const out = await w.processPending();
    expect(out).toEqual(['subscription.charged:processed']);
    expect(w.db.tables.subscriptionPayment).toHaveLength(2);
  });

  it('a replayed old `activated` after `halted` changes nothing (fetch-on-process)', async () => {
    const { w, sub } = await active();
    const activated = w.db.tables.webhookEvent.find(
      (e: any) => e.eventType === 'subscription.activated',
    );
    await w.gw.advance(sub, 'halted');
    await w.deliverAll();
    const raw = JSON.stringify(activated.payload);
    await w.post({
      eventId: 'evt_replayed_old',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    await w.processPending();
    expect(w.paid().status).toBe('on_hold');
  });

  it("with Razorpay unreachable, an older event's own entity never moves the row back", async () => {
    const { w, sub } = await active();
    const activated = w.db.tables.webhookEvent.find(
      (e: any) => e.eventType === 'subscription.activated',
    );
    await w.gw.advance(sub, 'halted');
    await w.deliverAll();
    w.gw.failNext.getSubscription = 1;
    const payload = { ...activated.payload, created_at: 1 };
    const raw = JSON.stringify(payload);
    await w.post({
      eventId: 'evt_old_entity',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    const out = await w.processPending();
    expect(out).toEqual(['subscription.activated:stale']);
    expect(w.paid().status).toBe('on_hold');
  });

  it('a server sync with Razorpay down retries instead of guessing', async () => {
    const { w, sub } = await active();
    w.gw.failNext.getSubscription = 1;
    await w.service.syncSubscription(sub, 'pay_x');
    expect(await w.processPending()).toEqual(['subscription.sync:failed']);
    const ev = w.db.tables.webhookEvent.find(
      (e: any) => e.eventType === 'subscription.sync',
    );
    expect(ev).toMatchObject({ status: 'failed' });
    expect(await w.processPending()).toEqual(['subscription.sync:processed']);
  });

  it('completed → expired and a Free row opens', async () => {
    const { w, sub } = await active();
    (w.gw as any).subs.get(sub).entity.status = 'completed';
    w.gw.emit('subscription.completed', (w.gw as any).subs.get(sub).entity);
    await w.deliverAll();
    expect(w.paid().status).toBe('expired');
    expect(w.live()).toMatchObject({ source: 'free' });
  });
});

describe('matching and environment (§6.3)', () => {
  it("another environment's events are ignored", async () => {
    const w = world();
    const s = await w.subscribe();
    (w.gw as any).subs.get(s.subscriptionId).entity.notes.env = 'production';
    const out = await w.deliverAll();
    expect(out.every((o) => o.endsWith(':ignored'))).toBe(true);
    expect(w.paid()).toBeUndefined();
  });

  it('a Razorpay subscription we never started is never turned into a row', async () => {
    const w = world();
    const stray = await w.gw.createSubscription({
      planRef: 'plan_GrowthMonthly01',
      totalCount: 1,
      customerNotify: false,
      notes: { restaurant_id: 'biz-1', env: 'test' },
    });
    await w.gw.authorize(stray.id);
    const out = await w.deliverAll();
    expect(out.some((o) => o.endsWith(':needs_attention'))).toBe(true);
    expect(w.paid()).toBeUndefined();
  });
});

describe('refunds (credit note per refund)', () => {
  it('refund.processed records the refund once and issues the credit note', async () => {
    const w = world();
    await w.subscribe();
    await w.deliverAll();
    const pay = w.db.tables.subscriptionPayment[0];
    const event = {
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_00000000000001',
            payment_id: pay.gatewayPaymentId,
            amount: 82482,
            created_at: 1_793_000_000,
          },
        },
      },
      created_at: 1_793_000_000,
    };
    const raw = JSON.stringify(event);
    await w.post({
      eventId: 'evt_refund',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    await w.post({
      eventId: 'evt_refund_again',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    await w.processPending();
    expect(w.db.tables.subscriptionRefund).toHaveLength(1);
    expect(w.db.tables.subscriptionPayment[0].refundedPaise).toBe(82482);
    expect(w.invoices.issueCreditNoteForRefund).toHaveBeenCalledTimes(1);
  });
});

describe('the retry job and the admin retry (§6.2 step 4)', () => {
  it('billing:rzp-webhook-retry runs events the request path never finished', async () => {
    const { RzpBillingWebhookRetryService } = jest.requireActual(
      './rzp-billing-webhook-retry.service',
    ) as typeof import('./rzp-billing-webhook-retry.service');
    const w = world();
    await w.subscribe();
    await w.gw.flush();
    for (const d of w.deliveries.splice(0)) await w.post(d);
    // Stored a while ago, never processed (the process restarted).
    for (const e of w.db.tables.webhookEvent)
      e.createdAt = new Date(Date.now() - 120_000);
    const job = new RzpBillingWebhookRetryService(w.db as any, w.service);
    const ran = await job.retryDue(new Date());
    expect(ran).toBeGreaterThan(0);
    expect(w.paid()).toMatchObject({ status: 'active', source: 'razorpay' });
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(1);
  });

  it("the admin queue's retry runs a Razorpay event through its own pipeline, never Dodo's", async () => {
    const { BillingWebhookService } = jest.requireActual(
      '../billing-webhook.service',
    ) as typeof import('../billing-webhook.service');
    const w = world();
    const raw = JSON.stringify({
      event: 'subscription.activated',
      payload: {
        subscription: {
          entity: { id: 'sub_unknown0000001', notes: { env: 'test' } },
        },
      },
      created_at: 1_793_000_000,
    });
    await w.post({
      eventId: 'evt_A',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    await w.processPending();
    const ev = w.db.tables.webhookEvent[0];
    expect(ev.status).toBe('needs_attention');
    const dodo = new BillingWebhookService(
      w.db as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      undefined,
      undefined,
      w.service,
    );
    expect(await dodo.reclaim(ev.id, { force: true })).toBe(true);
    const spy = jest.spyOn(w.service, 'process');
    await dodo.process(ev.id);
    expect(spy).toHaveBeenCalledWith(ev.id, expect.any(Date));
  });
});

describe('review fixes: a captured charge is never lost (money-path B1-B4, S1, S2)', () => {
  async function active() {
    const w = world();
    const s = await w.subscribe();
    await w.deliverAll();
    return { w, sub: s.subscriptionId };
  }

  it('B1: a late renewal charge, Razorpay down, after a newer state: still one payment and one invoice', async () => {
    const { w, sub } = await active();
    await w.gw.advance(sub, 'renewal');
    await w.gw.flush();
    const renewal = w.deliveries
      .splice(0)
      .filter((d) => d.rawBody.includes('subscription.charged'));
    await w.gw.advance(sub, 'payment_failed');
    await w.deliverAll();
    // The late charged event carries an older timestamp; the fetch fails.
    const late = JSON.parse(renewal[0].rawBody);
    late.created_at = 1;
    const raw = JSON.stringify(late);
    w.gw.failNext.getSubscription = 1;
    await w.post({
      eventId: 'evt_late_charge',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    expect(await w.processPending()).toEqual([
      'subscription.charged:processed',
    ]);
    expect(w.db.tables.subscriptionPayment).toHaveLength(2);
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(2);
    expect(w.paid().status).toBe('past_due');
  });

  it('B2: charged, then cancelled from the UPI app before we processed anything: the paid month is kept and invoiced', async () => {
    const trialEnd = new Date('2026-10-30T10:00:00Z');
    const w = world({ trialEnd });
    const s = await w.subscribe();
    await w.deliverAll();
    await w.gw.advance(s.subscriptionId, 'start', trialEnd);
    await w.gw.flush();
    const held = w.deliveries.splice(0);
    await w.gw.advance(
      s.subscriptionId,
      'customer_cancelled',
      new Date(trialEnd.getTime() + 60_000),
    );
    await w.gw.flush();
    w.deliveries.splice(0);
    for (const d of held) await w.post(d);
    const out = await w.processPending();
    expect(out.some((o) => o.endsWith(':ignored'))).toBe(false);
    expect(w.paid()).toMatchObject({ source: 'razorpay', status: 'canceled' });
    expect(w.db.tables.subscriptionPayment).toHaveLength(1);
    expect(w.invoices.issueInvoiceForPayment).toHaveBeenCalledTimes(1);
  });

  it('B3: the lapse job keeps an approved conversion on its trial; no second mandate; the grant converts', async () => {
    const trialEnd = new Date('2026-10-30T10:00:00Z');
    const later = new Date(trialEnd.getTime() + 3_600_000);
    const w = world({ trialEnd });
    const s = await w.subscribe();
    await w.deliverAll();
    await new SubscriptionService(w.db as any, {} as any).handleLapses(later);
    expect(w.live()).toMatchObject({
      status: 'trialing',
      pendingRzpSubscriptionId: s.subscriptionId,
    });
    const { resolveEntitlement } = jest.requireActual(
      'src/lib/billing',
    ) as typeof import('src/lib/billing');
    expect(
      (await resolveEntitlement(w.db as any, 'biz-1', later)).entitled,
    ).toBe('trial');
    await expect(
      w.checkout.checkout('biz-1', w.owner, 'growth', 'month', later),
    ).rejects.toMatchObject({
      response: { code: 'ALREADY_SUBSCRIBED' },
    });
    await w.gw.advance(s.subscriptionId, 'start', trialEnd);
    await w.deliverAll();
    expect(w.paid()).toMatchObject({ status: 'active' });
    expect(w.db.tables.trialGrant[0]).toMatchObject({ endReason: 'converted' });
    // Bounded: a mandate that never starts doesn't keep the trial for ever.
    const w2 = world({ trialEnd });
    await w2.subscribe();
    await w2.deliverAll();
    await new SubscriptionService(w2.db as any, {} as any).handleLapses(
      new Date(trialEnd.getTime() + 49 * 3_600_000),
    );
    expect(w2.live()).toMatchObject({ source: 'free' });
  });

  it('B4: a plan whose Razorpay plan bills another amount is not sold', async () => {
    const w = world();
    w.db.tables.subscriptionPlan.find(
      (p: any) => p.slug === 'growth',
    ).priceMonthly = new Prisma.Decimal(799);
    w.gw.connect(async () => ({ amountPaise: 82482, period: 'monthly' }));
    await expect(
      w.checkout.checkout('biz-1', w.owner, 'growth', 'month', NOW),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_NOT_PURCHASABLE' },
    });
  });

  it('S1: a refund that arrives before its charge waits for it', async () => {
    const w = world();
    const event = {
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_00000000000009',
            payment_id: 'pay_notyetrecorded',
            amount: 100,
          },
        },
      },
      created_at: 1,
    };
    const raw = JSON.stringify(event);
    await w.post({
      eventId: 'evt_early_refund',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    expect(await w.processPending()).toEqual(['refund.processed:failed']);
    expect(w.db.tables.webhookEvent[0].status).toBe('failed');
  });

  it('S2: a refund whose credit note cannot be issued is booked and parked for a person', async () => {
    const { CreditNoteError } = jest.requireActual(
      'src/lib/billing',
    ) as typeof import('src/lib/billing');
    const { w } = await active();
    w.invoices.issueCreditNoteForRefund.mockRejectedValueOnce(
      new CreditNoteError('WINDOW_CLOSED', 'late'),
    );
    const pay = w.db.tables.subscriptionPayment[0];
    const raw = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_00000000000010',
            payment_id: pay.gatewayPaymentId,
            amount: 100,
          },
        },
      },
      created_at: 1,
    });
    await w.post({
      eventId: 'evt_refund_cn',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    expect(await w.processPending()).toEqual([
      'refund.processed:needs_attention',
    ]);
    expect(w.db.tables.subscriptionRefund).toHaveLength(1);
  });
});

describe('review fixes: tenant and PII (audits)', () => {
  it('a Razorpay subscription without our restaurant note never matches a checkout', async () => {
    const w = world();
    const s = await w.subscribe();
    delete (w.gw as any).subs.get(s.subscriptionId).entity.notes.restaurant_id;
    const out = await w.deliverAll();
    expect(out.some((o) => o.endsWith(':needs_attention'))).toBe(true);
    expect(w.paid()).toBeUndefined();
  });

  it('a paid row never takes an event whose notes name another business', async () => {
    const w = world();
    const s = await w.subscribe();
    await w.deliverAll();
    (w.gw as any).subs.get(s.subscriptionId).entity.notes.restaurant_id =
      'biz-2';
    await w.gw.advance(s.subscriptionId, 'halted');
    const out = await w.deliverAll();
    expect(out).toEqual(['subscription.halted:needs_attention']);
    expect(w.paid().status).toBe('active');
  });

  it('the stored event keeps no payer email, phone or full VPA, and no tenant label before matching', async () => {
    const w = world();
    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_00000000000001',
            amount: 100,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            vpa: 'owner.name@okhdfc',
            email: 'owner@example.com',
            contact: '+919999999999',
            acquirer_data: { rrn: '123' },
            notes: { restaurant_id: 'biz-2' },
          },
        },
      },
      created_at: 1,
    });
    await w.post({
      eventId: 'evt_pii',
      rawBody: raw,
      signature: signRzpWebhook(raw, SECRET),
    });
    const stored = JSON.stringify(w.db.tables.webhookEvent[0].payload);
    expect(stored).not.toContain('owner@example.com');
    expect(stored).not.toContain('9999999999');
    expect(stored).not.toContain('owner.name@okhdfc');
    expect(stored).not.toContain('rrn');
    expect(stored).toContain('o***@okhdfc');
    expect(w.db.tables.webhookEvent[0].businessId).toBeNull();
  });
});
