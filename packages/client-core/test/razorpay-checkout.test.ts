import { describe, expect, it, vi } from 'vitest';
import {
  businessPlanAction,
  businessResultOutcome,
  confirmBusinessCheckout,
  mandateCopy,
  rupees,
  startBusinessCheckout,
  type BusinessBilling,
} from '../src/billing';
import type { Plan } from '../src/account/model';

/** Razorpay AutoPay on the web (billing-razorpay WEB-RZP-01..03). */
const ref = (slug: string) => ({ id: slug, slug, displayName: slug, maxTeamMembers: null, maxOrdersPerMonth: null, aiMessagesPerPeriod: null, maxDevices: null, campaignEmailsPerPeriod: null });
const plan = (slug: string, price: string): Plan =>
  ({ slug, name: slug, displayName: slug, priceMonthly: price, purchasable: slug !== 'free' }) as unknown as Plan;
const PLANS = [plan('free', '0.00'), plan('growth', '699.00'), plan('pro', '1199.00')];

function b(over: Partial<BusinessBilling> = {}): BusinessBilling {
  return {
    plan: ref('free'),
    billedPlan: ref('free'),
    entitled: 'free',
    status: 'active',
    hasPaidSubscription: false,
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    pendingPlanEffectiveAt: null,
    canManage: true,
    gateway: null,
    razorpay: null,
    ...over,
  } as BusinessBilling;
}

const SESSION = {
  amountPaise: 82482,
  pricePaise: 69900,
  taxPaise: 12582,
  interval: 'month' as const,
  firstChargeAt: null,
};

describe('mandateCopy (WEB-RZP-02)', () => {
  it('states the AutoPay amount incl. GST, how often, and that it starts today', () => {
    const c = mandateCopy(SESSION, 18);
    expect(c.recurring).toBe('₹824.82 a month');
    expect(c.breakdown).toBe('₹699 + 18% GST');
    expect(c.firstDebit).toBe('First debit today');
    expect(c.approval).toContain('₹824.82 a month (₹699 + 18% GST)');
    expect(c.approval).toContain('cancel any time');
  });

  it('a trial conversion says when the first debit is, in IST', () => {
    const c = mandateCopy({ ...SESSION, firstChargeAt: '2026-10-29T20:00:00Z' }, 18);
    // 29 Oct 20:00 UTC is 30 Oct in India.
    expect(c.firstDebit).toBe('First debit on 30 October');
    expect(c.approval).toContain('Nothing is charged until 30 October');
  });

  it('formats paise without float drift', () => {
    expect(rupees(35282)).toBe('₹352.82');
    expect(rupees(141482)).toBe('₹1,414.82');
    expect(rupees(69900)).toBe('₹699');
  });
});

describe('businessPlanAction with Razorpay', () => {
  it('an AutoPay row is not changed in place (phase C): blocked with a reason', () => {
    const paid = b({ plan: ref('growth'), billedPlan: ref('growth'), entitled: 'paid', hasPaidSubscription: true, gateway: 'razorpay' });
    expect(businessPlanAction(paid, PLANS[2], PLANS)).toMatchObject({ kind: 'blocked' });
    expect(businessPlanAction(paid, PLANS[1], PLANS)).toEqual({ kind: 'current' });
  });

  it('an approved trial conversion blocks a second checkout', () => {
    const trial = b({
      plan: ref('pro'),
      entitled: 'trial',
      status: 'trialing',
      razorpay: { mandateMethod: null, mandateMasked: null, nextChargeAt: null, checkout: { state: 'authorized', planSlug: 'growth', interval: 'month', firstChargeAt: '2026-10-30T10:00:00Z', startedAt: '2026-10-20T10:00:00Z' } },
    } as Partial<BusinessBilling>);
    expect(businessPlanAction(trial, PLANS[1], PLANS)).toMatchObject({ kind: 'blocked' });
  });

  it('a Free business checks out', () => {
    expect(businessPlanAction(b(), PLANS[1], PLANS)).toEqual({ kind: 'checkout' });
  });
});

describe('businessResultOutcome with Razorpay', () => {
  it('AutoPay approved for a later start is "scheduled", not pending forever', () => {
    const billing = b({
      entitled: 'trial',
      status: 'trialing',
      razorpay: { mandateMethod: null, mandateMasked: null, nextChargeAt: null, checkout: { state: 'authorized', planSlug: 'growth', interval: 'month', firstChargeAt: '2026-10-30T10:00:00Z', startedAt: '2026-10-20T10:00:00Z' } },
    } as Partial<BusinessBilling>);
    expect(businessResultOutcome({ billing, target: 'growth', dodoStatus: null, elapsedMs: 0, budgetMs: 120_000 })).toEqual({
      kind: 'scheduled',
      planSlug: 'growth',
      firstChargeAt: '2026-10-30T10:00:00Z',
    });
  });

  it('a verified confirm alone is still pending until the plan shows', () => {
    const billing = b({
      razorpay: { mandateMethod: null, mandateMasked: null, nextChargeAt: null, checkout: { state: 'confirming', planSlug: 'growth', interval: 'month', firstChargeAt: null, startedAt: '2026-10-20T10:00:00Z' } },
    } as Partial<BusinessBilling>);
    expect(businessResultOutcome({ billing, target: 'growth', dodoStatus: null, elapsedMs: 0, budgetMs: 120_000 })).toEqual({ kind: 'pending' });
  });
});

describe('checkout API', () => {
  const client = (data: unknown) =>
    ({ api: { POST: vi.fn(async () => ({ data, response: new Response(null, { status: 200 }) })) } }) as never;

  it('Dodo returns a URL; Razorpay returns the server-chosen session', async () => {
    await expect(startBusinessCheckout(client({ gateway: 'dodo', checkoutUrl: 'https://pay.test/x', razorpay: null }), 'biz-1', 'growth')).resolves.toEqual({ gateway: 'dodo', url: 'https://pay.test/x' });
    const session = { subscriptionId: 'sub_1', amountPaise: 82482 };
    const c = client({ gateway: 'razorpay', checkoutUrl: null, razorpay: session });
    await expect(startBusinessCheckout(c, 'biz-1', 'growth')).resolves.toEqual({ gateway: 'razorpay', session });
    // Only the slug and interval leave the browser.
    expect((c as any).api.POST.mock.calls[0][1].body).toEqual({ planSlug: 'growth', interval: 'month' });
  });

  it('confirm posts the handler response as is', async () => {
    const c = client({ status: 'confirming' });
    await confirmBusinessCheckout(c, 'biz-1', { razorpay_payment_id: 'pay_1', razorpay_subscription_id: 'sub_1', razorpay_signature: 'f'.repeat(64) });
    expect((c as any).api.POST.mock.calls[0][1].body).toEqual({ razorpayPaymentId: 'pay_1', razorpaySubscriptionId: 'sub_1', razorpaySignature: 'f'.repeat(64) });
  });
});

describe('AutoPay rows: no in-place cancel either (phase C)', () => {
  it('Free is not offered as a cancel on an AutoPay row', () => {
    const paid = b({ plan: ref('growth'), billedPlan: ref('growth'), entitled: 'paid', hasPaidSubscription: true, gateway: 'razorpay' });
    expect(businessPlanAction(paid, PLANS[0], PLANS)).toMatchObject({ kind: 'blocked' });
  });
});
