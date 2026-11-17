import { Prisma } from '@prisma/client';
import { limitOrNull, toPlanDto, toPlansTrialDto } from './subscription.mapper';

// The Dodo checkout path (BILLING_GATEWAY=dodo); Razorpay is the default and
// has its own suites (razorpay/*.spec.ts).
const previousGateway = process.env.BILLING_GATEWAY;
beforeAll(() => {
  process.env.BILLING_GATEWAY = 'dodo';
});
afterAll(() => {
  if (previousGateway === undefined) delete process.env.BILLING_GATEWAY;
  else process.env.BILLING_GATEWAY = previousGateway;
});

/**
 * Billing responses (PRD 18 BIL-FR-*): limits go out as `null` = unlimited,
 * `0` = not included, never the stored `-1`; prices are two-place strings
 * whether the row came from Prisma or from the JSON plans cache; internal
 * columns (Dodo product id, status, visibility) stay off the wire.
 */
const PRO = {
  id: 'p-pro',
  name: 'PRO',
  slug: 'pro',
  displayName: 'Pro',
  description: null,
  priceMonthly: new Prisma.Decimal('2499'),
  priceYearly: new Prisma.Decimal('24990.5'),
  currency: 'INR',
  dodoProductId: 'pdt_secret',
  rzpPlanIdMonthly: null,
  rzpPlanIdYearly: null,
  rzpPlanOriginMonthly: null,
  rzpPlanOriginYearly: null,
  maxLocations: 5,
  maxTeamMembers: 0,
  maxOrdersPerMonth: -1,
  maxDevices: -1,
  campaignEmailsPerPeriod: 2000,
  includedCreditsPaise: 0,
  aiMessagesPerPeriod: 1000,
  aiTrialMessages: 150,
  features: { kitchenDisplay: true, analytics: 'advanced', extra: 'x' },
  isPublic: true,
  sortOrder: 1,
  status: 'active',
  version: 1,
  supersedesPlanId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('limitOrNull', () => {
  it.each([
    [-1, null],
    [-5, null],
    [null, null],
    [undefined, null],
    [0, 0],
    [100, 100],
  ])('%p -> %p', (input, expected) => {
    expect(limitOrNull(input)).toBe(expected);
  });
});

describe('toPlanDto', () => {
  it('maps unlimited to null, keeps 0 as not included, formats prices', () => {
    const dto = toPlanDto(PRO);

    expect(dto).toEqual({
      id: 'p-pro',
      name: 'PRO',
      slug: 'pro',
      tier: 'PRO',
      displayName: 'Pro',
      description: null,
      priceMonthly: '2499.00',
      // Yearly isn't sold yet (D10): no yearly checkout price...
      priceYearly: null,
      // ...but the published yearly price is shown ("billed yearly").
      listPriceYearly: '24990.50',
      contactSales: false,
      currency: 'INR',
      purchasable: true,
      maxTeamMembers: 0,
      // Pricing v3: devices and campaign emails (null = unlimited).
      maxDevices: null,
      campaignEmailsPerPeriod: 2000,
      maxOrdersPerMonth: null,
      // The plan cards state the assistant allowance (BE-AI-05).
      aiMessagesPerPeriod: 1000,
      aiTrialMessages: 150,
      features: {
        kitchenDisplay: true,
        analytics: 'advanced',
        // Display only, from the registry tiers (D7).
        inventory: true,
        expenses: true,
        api: false,
        // Pricing v3: branding removal, hub, accounting files and priority
        // support are Pro; franchise stays Enterprise.
        whiteLabel: true,
        onlineOrdering: true,
        reviews: true,
        lanHub: true,
        accountingIntegrations: true,
        prioritySupport: true,
        franchise: false,
      },
      sortOrder: 1,
    });
    expect(dto).not.toHaveProperty('dodoProductId');
    expect(dto).not.toHaveProperty('status');
  });

  it('handles a row read back from the JSON cache (Decimal as string)', () => {
    const cached: unknown = JSON.parse(
      JSON.stringify({ ...PRO, dodoProductId: null, priceYearly: null }),
    );

    const dto = toPlanDto(cached as typeof PRO);

    expect(dto.priceMonthly).toBe('2499.00');
    expect(dto.priceYearly).toBeNull();
    expect(dto.purchasable).toBe(false);
  });
});

describe('toPlansTrialDto (MKT-BE-2)', () => {
  const plans = [{ slug: 'free' }, { slug: 'pro' }];

  it('reports the trial length and plan when the trial plan is listed', () => {
    expect(
      toPlansTrialDto({ trialDays: 14, trialPlanSlug: 'pro' }, plans),
    ).toEqual({ days: 14, planSlug: 'pro' });
  });

  it('is null when the trial plan is not a public, active plan', () => {
    expect(
      toPlansTrialDto({ trialDays: 14, trialPlanSlug: 'enterprise' }, plans),
    ).toBeNull();
    expect(
      toPlansTrialDto({ trialDays: 14, trialPlanSlug: 'pro' }, []),
    ).toBeNull();
  });
});

describe('toPlanDto: plans v2 ladder', () => {
  const row = (o: Partial<typeof PRO>) => ({ ...PRO, ...o }) as typeof PRO;

  it('derives each plan tier from its slug, versions included', () => {
    expect(toPlanDto(row({ slug: 'free' })).tier).toBe('FREE');
    expect(toPlanDto(row({ slug: 'starter' })).tier).toBe('STARTER');
    expect(toPlanDto(row({ slug: 'growth' })).tier).toBe('GROWTH');
    expect(toPlanDto(row({ slug: 'pro-v3' })).tier).toBe('PRO');
    expect(toPlanDto(row({ slug: 'enterprise-v1' })).tier).toBe('ENTERPRISE');
  });

  it('Enterprise has no self-serve price: contact sales, never purchasable', () => {
    const dto = toPlanDto(
      row({
        slug: 'enterprise',
        priceMonthly: new Prisma.Decimal('0'),
        priceYearly: null,
        dodoProductId: 'pdt_x',
      }),
    );
    expect(dto.contactSales).toBe(true);
    expect(dto.purchasable).toBe(false);
    expect(dto.listPriceYearly).toBeNull();
  });

  it('a v2 paid plan without a gateway product is not purchasable', () => {
    const dto = toPlanDto(
      row({
        slug: 'starter',
        priceMonthly: new Prisma.Decimal('299'),
        priceYearly: new Prisma.Decimal('2990'),
        dodoProductId: null,
      }),
    );
    expect(dto.purchasable).toBe(false);
    expect(dto.contactSales).toBe(false);
    expect(dto.priceYearly).toBeNull();
    expect(dto.listPriceYearly).toBe('2990.00');
  });

  it('Free is not contact-sales and has no yearly price', () => {
    const dto = toPlanDto(
      row({
        slug: 'free',
        priceMonthly: new Prisma.Decimal('0'),
        priceYearly: null,
        dodoProductId: null,
      }),
    );
    expect(dto.contactSales).toBe(false);
    expect(dto.listPriceYearly).toBeNull();
  });

  it('display flags follow the v3 tiers', () => {
    expect(toPlanDto(row({ slug: 'free' })).features).toEqual({
      kitchenDisplay: false,
      analytics: 'basic',
      inventory: false,
      // A Free pick, not a plan grant.
      expenses: false,
      api: false,
      whiteLabel: false,
      // View-only guest page on Free (PLANS §10).
      onlineOrdering: false,
      reviews: false,
      lanHub: false,
      accountingIntegrations: false,
      prioritySupport: false,
      franchise: false,
    });
    expect(toPlanDto(row({ slug: 'starter' })).features).toMatchObject({
      // Pricing v4: one kitchen screen on Starter.
      kitchenDisplay: true,
      analytics: 'basic',
      inventory: false,
      expenses: true,
      onlineOrdering: true,
      reviews: true,
      whiteLabel: false,
    });
    expect(toPlanDto(row({ slug: 'growth' })).features).toMatchObject({
      kitchenDisplay: true,
      analytics: 'advanced',
      inventory: true,
      api: false,
      whiteLabel: false,
      lanHub: false,
    });
    expect(toPlanDto(row({ slug: 'pro' })).features).toMatchObject({
      whiteLabel: true,
      lanHub: true,
      accountingIntegrations: true,
      prioritySupport: true,
      api: false,
      franchise: false,
    });
    expect(toPlanDto(row({ slug: 'enterprise' })).features).toMatchObject({
      api: true,
      whiteLabel: true,
      franchise: true,
    });
  });
});

describe('purchasable with Razorpay as the default gateway', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved, BILLING_GATEWAY: 'dodo' };
  });
  const rzpPro = () =>
    ({
      ...PRO,
      dodoProductId: null,
      rzpPlanIdMonthly: 'plan_ProMonthly00001',
    }) as any;

  it('Razorpay is the default; without usable keys nothing is on sale', () => {
    delete process.env.BILLING_GATEWAY;
    delete process.env.RZP_BILLING_KEY_ID;
    delete process.env.RZP_BILLING_KEY_SECRET;
    expect(toPlanDto(rzpPro()).purchasable).toBe(false);
  });

  it('with the fake (or allowed keys) a plan with a Razorpay plan id is on sale', () => {
    process.env.BILLING_GATEWAY = 'fake';
    process.env.NODE_ENV = 'test';
    expect(toPlanDto(rzpPro()).purchasable).toBe(true);
    delete process.env.BILLING_GATEWAY;
    process.env.RZP_BILLING_KEY_ID = 'rzp_test_ABCDEFGHIJKLMN';
    process.env.RZP_BILLING_KEY_SECRET = 'x';
    process.env.RZP_BILLING_ALLOW_TEST_KEYS = 'true';
    expect(toPlanDto(rzpPro()).purchasable).toBe(true);
  });
});
