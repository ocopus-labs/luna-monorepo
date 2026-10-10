// `GET /subscription/plans` (MKT-BE-2): the trial line is sourced from the
// billing config, and null when the trial plan isn't a listed plan.
jest.mock('./plan.service', () => ({ PlanService: class PlanService {} }));
jest.mock('./business-billing.service', () => ({
  BusinessBillingService: class BusinessBillingService {},
}));

import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { SubscriptionController } from './subscription.controller';

const plan = (slug: string) => ({
  id: `p-${slug}`,
  name: slug.toUpperCase(),
  slug,
  displayName: slug,
  description: null,
  priceMonthly: new Prisma.Decimal('0'),
  priceYearly: null,
  currency: 'INR',
  dodoProductId: null,
  maxLocations: -1,
  maxTeamMembers: -1,
  maxOrdersPerMonth: -1,
  features: {},
  isPublic: true,
  sortOrder: 0,
  status: 'active',
});

function setup(slugs: string[]) {
  const planService = {
    getAllPublicPlans: jest.fn().mockResolvedValue(slugs.map(plan)),
  };
  return new SubscriptionController(planService as never, {} as never);
}

describe('SubscriptionController.getPlans trial', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('defaults to a 14-day Pro trial', async () => {
    delete process.env.BILLING_TRIAL_DAYS;
    delete process.env.BILLING_TRIAL_PLAN_SLUG;
    const res = await setup(['free', 'pro']).getPlans();
    expect(res.trial).toEqual({ days: 14, planSlug: 'pro' });
  });

  it('follows BILLING_TRIAL_DAYS and BILLING_TRIAL_PLAN_SLUG', async () => {
    process.env.BILLING_TRIAL_DAYS = '21';
    process.env.BILLING_TRIAL_PLAN_SLUG = 'enterprise';
    const res = await setup(['free', 'pro', 'enterprise']).getPlans();
    expect(res.trial).toEqual({ days: 21, planSlug: 'enterprise' });
  });

  it('is null when the trial plan is not public and active', async () => {
    delete process.env.BILLING_TRIAL_PLAN_SLUG;
    const res = await setup(['free']).getPlans();
    expect(res.trial).toBeNull();
    expect(res.plans).toHaveLength(1);
  });
});
