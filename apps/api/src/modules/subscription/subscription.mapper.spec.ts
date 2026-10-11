import { Prisma } from '@prisma/client';
import { limitOrNull, toPlanDto } from './subscription.mapper';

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
  maxLocations: 5,
  maxTeamMembers: 0,
  maxOrdersPerMonth: -1,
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
      displayName: 'Pro',
      description: null,
      priceMonthly: '2499.00',
      // Yearly isn't sold yet (D10): hidden from the public plan list.
      priceYearly: null,
      currency: 'INR',
      purchasable: true,
      maxLocations: 5,
      maxTeamMembers: 0,
      maxOrdersPerMonth: null,
      // The plan cards state the assistant allowance (BE-AI-05).
      aiMessagesPerPeriod: 1000,
      features: {
        kitchenDisplay: true,
        analytics: 'advanced',
        // Display only, from the registry tiers (D7): Free-tier features.
        inventory: true,
        expenses: true,
        api: false,
        whiteLabel: false,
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
