/* eslint-disable @typescript-eslint/require-await -- an in-memory stand-in for an async gateway interface */
import { Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  billingConfig,
  signRzpCheckout,
  signRzpWebhook,
  toUnix,
  verifyRzpCheckoutSignature,
} from 'src/lib/billing';
import {
  GatewayCallError,
  MANDATE_CAPABILITIES,
  type BillingGatewayV2,
  type CreatePlanInput,
  type CreateSubscriptionInput,
  type GatewayPlanV2,
  type GatewaySubscriptionV2,
  type Page,
} from '../billing-gateway';
import { toPayment, toPlan, toSubscription } from './rzp-entities';
import { FAKE_RZP_KEY_SECRET, rzpWebhookSecrets } from './rzp-webhook-secrets';

type Json = Record<string, unknown>;

/** Razorpay's error code for an unknown id (not one of ours). */
const RZP_BAD_REQUEST = 'BAD_REQUEST_ERROR';

/** How the fake delivers a signed event; by default an HTTP POST to ourselves. */
export type FakeRzpDelivery = (input: {
  eventId: string;
  rawBody: string;
  signature: string;
}) => Promise<void>;

/** What the dev-only advance endpoint can make happen (§13.3). */
export const FAKE_RZP_ADVANCES = [
  'renewal',
  'start',
  'payment_failed',
  'halted',
  'recovered',
  'customer_cancelled',
  'customer_paused',
] as const;
export type FakeRzpAdvance = (typeof FAKE_RZP_ADVANCES)[number];

function rid(prefix: string): string {
  // Razorpay ids are a prefix + 14 alphanumerics.
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(14);
  let out = '';
  for (const b of bytes) out += chars[b % chars.length];
  return `${prefix}_${out}`;
}

function addInterval(d: Date, period: string): Date {
  const next = new Date(d);
  if (period === 'yearly') next.setUTCFullYear(next.getUTCFullYear() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

interface FakeSub {
  entity: Json;
  /** The authorisation payment the fake checkout "approves". */
  authPaymentId: string;
}

/**
 * Network-free stand-in for Razorpay (BE-RZP-17, §13.3): the only Razorpay
 * gateway in unit tests, CI and agents' e2e (`BILLING_GATEWAY=fake`, refused
 * in production).
 *
 * - Subscriptions and plans live in memory, Razorpay-shaped (`sub_…`,
 *   `pay_…`, unix seconds), and go through the same entity mapper as the
 *   real client.
 * - Every event is **HMAC-signed** with the configured webhook secret and
 *   POSTed to `/webhook/rzp-billing`, so e2e exercises verify, store and
 *   process exactly as a Razorpay delivery does.
 * - The web gets `gateway: 'fake'` with a pre-signed authorisation; the fake
 *   modal posts it to the real confirm endpoint, which calls `authorize`.
 * - `advance` (dev-only route) runs renewals, failures, halts, recoveries
 *   and customer cancels without waiting a billing period.
 */
export class FakeRazorpayGateway implements BillingGatewayV2 {
  readonly kind = 'fake' as const;
  readonly capabilities = MANDATE_CAPABILITIES;
  readonly issuesOwnInvoices = true as const;
  readonly mode = 'test' as const;
  readonly publicKeyId = 'rzp_test_fakeocopusbilling';
  private readonly logger = new Logger(FakeRazorpayGateway.name);
  private readonly subs = new Map<string, FakeSub>();
  private readonly plans = new Map<string, Json>();
  private readonly pendingDeliveries = new Set<Promise<void>>();
  /** Amount (paise, incl. GST) and period of a plan id we didn't create in memory. */
  private planLookup: (
    planId: string,
  ) => Promise<{ amountPaise: number; period: 'monthly' | 'yearly' } | null> =
    async () => null;
  /** Test hook: fail the next N calls of a method transiently. */
  readonly failNext: Partial<
    Record<'getSubscription' | 'createSubscription', number>
  > = {};

  constructor(
    private delivery: FakeRzpDelivery | null = null,
    private readonly delayMs = 300,
  ) {}

  /** Resolve plan amounts from our plan rows (the fake's memory resets). */
  connect(
    planLookup: (
      planId: string,
    ) => Promise<{ amountPaise: number; period: 'monthly' | 'yearly' } | null>,
  ) {
    this.planLookup = planLookup;
  }

  setDelivery(delivery: FakeRzpDelivery) {
    this.delivery = delivery;
  }

  /** Tests: wait for every scheduled delivery. */
  async flush(): Promise<void> {
    while (this.pendingDeliveries.size > 0) {
      await Promise.all([...this.pendingDeliveries]);
    }
  }

  private static httpDelivery: FakeRzpDelivery = async ({
    eventId,
    rawBody,
    signature,
  }) => {
    const port = process.env.PORT || '3000';
    const res = await fetch(`http://127.0.0.1:${port}/webhook/rzp-billing`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signature,
        'x-razorpay-event-id': eventId,
      },
      body: rawBody,
    });
    if (!res.ok) throw new Error(`fake delivery answered ${res.status}`);
  };

  private failing(method: 'getSubscription' | 'createSubscription') {
    const n = this.failNext[method] ?? 0;
    if (n > 0) {
      this.failNext[method] = n - 1;
      return new GatewayCallError(503, null, true);
    }
    return null;
  }

  /** Build, sign and deliver one Razorpay-shaped event. */
  emit(event: string, sub: Json, payment?: Json, at = new Date()): string {
    const body: Json = {
      entity: 'event',
      account_id: 'acc_fakeocopus0001',
      event,
      contains: payment ? ['subscription', 'payment'] : ['subscription'],
      payload: {
        subscription: { entity: { ...sub } },
        ...(payment ? { payment: { entity: { ...payment } } } : {}),
      },
      created_at: toUnix(at),
    };
    const rawBody = JSON.stringify(body);
    const secret = rzpWebhookSecrets().current;
    const eventId = rid('evt');
    if (!secret) {
      this.logger.warn(`fake ${event} not delivered: no webhook secret`);
      return eventId;
    }
    const signature = signRzpWebhook(rawBody, secret);
    const deliver = this.delivery ?? FakeRazorpayGateway.httpDelivery;
    const run = new Promise<void>((resolve) =>
      setTimeout(resolve, this.delayMs),
    )
      .then(() => deliver({ eventId, rawBody, signature }))
      .catch((err) =>
        this.logger.warn(`fake event ${event} not delivered: ${err}`),
      );
    this.pendingDeliveries.add(run);
    void run.finally(() => this.pendingDeliveries.delete(run));
    return eventId;
  }

  private async amountOf(planId: string) {
    const mem = this.plans.get(planId);
    if (mem) {
      const item = mem.item as Json;
      return {
        amountPaise: Number(item.amount),
        period:
          mem.period === 'yearly' ? ('yearly' as const) : ('monthly' as const),
      };
    }
    return (
      (await this.planLookup(planId)) ?? {
        amountPaise: 0,
        period: 'monthly' as const,
      }
    );
  }

  private paymentFor(sub: Json, amountPaise: number, id = rid('pay')): Json {
    const fee = Math.round(amountPaise * 0.02);
    return {
      id,
      entity: 'payment',
      amount: amountPaise,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
      vpa: 'success@razorpay',
      captured: true,
      invoice_id: rid('inv'),
      customer_id: sub.customer_id,
      fee: fee + Math.round(fee * 0.18),
      tax: Math.round(fee * 0.18),
      error_code: null,
      created_at: toUnix(new Date()),
      notes: [],
    };
  }

  // ── BillingGatewayV2 ───────────────────────────────────────────────────

  async createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<GatewaySubscriptionV2> {
    const err = this.failing('createSubscription');
    if (err) throw err;
    const id = rid('sub');
    const now = new Date();
    const entity: Json = {
      id,
      entity: 'subscription',
      plan_id: input.planRef,
      customer_id: null,
      status: 'created',
      current_start: null,
      current_end: null,
      ended_at: null,
      quantity: 1,
      notes: { ...input.notes },
      charge_at: input.startAt ? toUnix(input.startAt) : null,
      start_at: input.startAt ? toUnix(input.startAt) : null,
      end_at: null,
      auth_attempts: 0,
      total_count: input.totalCount,
      paid_count: 0,
      customer_notify: input.customerNotify,
      created_at: toUnix(now),
      expire_by: input.expireBy ? toUnix(input.expireBy) : null,
      short_url: `https://rzp.io/i/fake${id.slice(4, 10)}`,
      has_scheduled_changes: false,
      remaining_count: input.totalCount,
    };
    this.subs.set(id, { entity, authPaymentId: rid('pay') });
    return toSubscription(entity);
  }

  private get(id: string): FakeSub {
    const sub = this.subs.get(id);
    // What the real client throws for an id Razorpay doesn't know.
    if (!sub) throw new GatewayCallError(400, RZP_BAD_REQUEST, false);
    return sub;
  }

  async cancel(subscriptionId: string, opts: { atCycleEnd: boolean }) {
    const { entity } = this.get(subscriptionId);
    if (!opts.atCycleEnd) {
      entity.status = 'cancelled';
      entity.ended_at = toUnix(new Date());
      this.emit('subscription.cancelled', entity);
    }
    return toSubscription(entity);
  }

  async getSubscription(subscriptionId: string) {
    const err = this.failing('getSubscription');
    if (err) throw err;
    return toSubscription(this.get(subscriptionId).entity);
  }

  async listSubscriptions(cursor: { skip: number; count: number }) {
    const all = [...this.subs.values()].map((s) => toSubscription(s.entity));
    const items = all.slice(cursor.skip, cursor.skip + cursor.count);
    return {
      items,
      nextSkip:
        cursor.skip + items.length < all.length
          ? cursor.skip + items.length
          : null,
    };
  }

  async getPayment(paymentId: string) {
    return toPayment({
      id: paymentId,
      status: 'captured',
      amount: 0,
      currency: 'INR',
    });
  }

  async refund(paymentId: string, amountPaise: number) {
    void paymentId;
    void amountPaise;
    return { refundId: rid('rfnd'), status: 'processed' };
  }

  async describePlan(planId: string): Promise<GatewayPlanV2 | null> {
    const mem = this.plans.get(planId);
    if (mem) return toPlan(mem);
    if (!planId || planId.includes('missing')) return null;
    const known = await this.planLookup(planId);
    if (!known) return null;
    return {
      planId,
      period: known.period,
      interval: 1,
      amountPaise: known.amountPaise,
      currency: 'INR',
      name: null,
      notes: {},
    };
  }

  async listPlans(cursor: {
    skip: number;
    count: number;
  }): Promise<Page<GatewayPlanV2>> {
    const all = [...this.plans.values()].map(toPlan);
    const items = all.slice(cursor.skip, cursor.skip + cursor.count);
    return {
      items,
      nextSkip:
        cursor.skip + items.length < all.length
          ? cursor.skip + items.length
          : null,
    };
  }

  async createPlan(input: CreatePlanInput): Promise<GatewayPlanV2> {
    const id = rid('plan');
    const entity: Json = {
      id,
      entity: 'plan',
      interval: 1,
      period: input.interval === 'year' ? 'yearly' : 'monthly',
      item: {
        name: input.name,
        amount: input.amountPaise,
        currency: input.currency,
        description: input.description ?? null,
      },
      notes: input.notes,
      created_at: toUnix(new Date()),
    };
    this.plans.set(id, entity);
    return toPlan(entity);
  }

  /** Seed a plan as if made in the dashboard (adoption tests). */
  seedPlan(entity: Json) {
    this.plans.set(entity.id as string, entity);
  }

  verifyCheckoutSignature(input: {
    paymentId: string;
    subscriptionId: string;
    signature: string;
  }): boolean {
    return verifyRzpCheckoutSignature({
      ...input,
      keySecret: FAKE_RZP_KEY_SECRET,
    });
  }

  // ── Fake-only: the checkout modal and time travel ──────────────────────

  /** The pre-signed handler response the fake checkout modal posts back. */
  fakeAuthorization(subscriptionId: string): {
    paymentId: string;
    signature: string;
  } {
    const sub = this.get(subscriptionId);
    return {
      paymentId: sub.authPaymentId,
      signature: signRzpCheckout(
        sub.authPaymentId,
        subscriptionId,
        FAKE_RZP_KEY_SECRET,
      ),
    };
  }

  /**
   * The owner approved the mandate in the fake modal. A future start
   * (trial conversion) only authenticates; otherwise the first charge runs
   * now: `authenticated` → `activated` → `charged`.
   */
  async authorize(subscriptionId: string, now = new Date()): Promise<void> {
    const sub = this.get(subscriptionId);
    const e = sub.entity;
    if (e.status !== 'created') return;
    e.customer_id = e.customer_id ?? rid('cust');
    e.auth_attempts = 1;
    const startAt =
      typeof e.start_at === 'number' ? new Date(e.start_at * 1000) : null;
    if (startAt && startAt > now) {
      e.status = 'authenticated';
      this.emit(
        'subscription.authenticated',
        e,
        this.paymentFor(e, 500, sub.authPaymentId),
      );
      return;
    }
    e.status = 'authenticated';
    this.emit('subscription.authenticated', e);
    await this.startCycle(sub, now, sub.authPaymentId);
  }

  private async startCycle(sub: FakeSub, now: Date, paymentId?: string) {
    const e = sub.entity;
    const { amountPaise, period } = await this.amountOf(e.plan_id as string);
    const end = addInterval(now, period);
    const wasActive = e.status === 'active';
    e.status = 'active';
    e.current_start = toUnix(now);
    e.current_end = toUnix(end);
    e.charge_at = toUnix(end);
    e.paid_count = Number(e.paid_count ?? 0) + 1;
    e.remaining_count = Math.max(
      0,
      Number(e.total_count ?? 0) - Number(e.paid_count),
    );
    if (!wasActive) this.emit('subscription.activated', { ...e });
    this.emit(
      'subscription.charged',
      { ...e },
      this.paymentFor(e, amountPaise, paymentId),
    );
  }

  /** Dev-only time travel (`POST /api/v1/__test__/billing/advance`). */
  async advance(subscriptionId: string, to: FakeRzpAdvance, now = new Date()) {
    const sub = this.get(subscriptionId);
    const e = sub.entity;
    switch (to) {
      case 'start':
      case 'renewal': {
        const from =
          to === 'renewal' && typeof e.current_end === 'number'
            ? new Date(e.current_end * 1000)
            : now;
        await this.startCycle(sub, from);
        break;
      }
      case 'payment_failed':
        e.status = 'pending';
        this.emit('subscription.pending', e);
        break;
      case 'halted':
        e.status = 'halted';
        this.emit('subscription.halted', e);
        break;
      case 'recovered':
        e.status = 'active';
        await this.startCycle(sub, now);
        break;
      case 'customer_paused':
        e.status = 'paused';
        e.pause_initiated_by = 'customer';
        this.emit('subscription.paused', e);
        break;
      case 'customer_cancelled':
        e.status = 'cancelled';
        e.ended_at = toUnix(now);
        e.cancel_initiated_by = 'customer';
        this.emit('subscription.cancelled', e);
        break;
    }
    return toSubscription(e);
  }
}

/** True when the fake is the configured gateway (never in production). */
export function fakeRazorpayActive(): boolean {
  return billingConfig().gateway === 'fake';
}
