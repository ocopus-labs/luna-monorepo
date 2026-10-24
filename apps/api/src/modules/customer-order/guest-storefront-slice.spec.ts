import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
// BND-3b: the services import these barrels; keep them to the names used.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// Real OnlineOrderService / CustomerOrderService with plain mocks: M4 public
// status checks, CUS-04 server-side Stripe amount, 7c credentials removed
// mid-checkout, CUS-09 encrypted Customer PII on the QR self-order path.
// The daily call number has its own spec (daily-number.util.spec).
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/payment', () => ({
  ...require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
  RazorpayService: class RazorpayService {},
  RazorpaySettlementService: class RazorpaySettlementService {},
}));
jest.mock('src/modules/customer-auth', () => ({
  CustomerLinkerService: class CustomerLinkerService {},
}));
jest.mock('src/modules/coupon', () => ({
  CouponService: class CouponService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: jest.requireActual('src/lib/common/utils/phone.util')
    .normalizePhone,
  phoneKey: (p: string) => p,
}));

import { Logger } from '@nestjs/common';
import { DEFAULT_STOREFRONT_SETTINGS, projectStorefront } from '@ocopus/domain';
import { OnlineOrderService } from './online-order.service';
import { CustomerOrderService } from './customer-order.service';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

/**
 * GC1 (guest-customization-plan §6.3): the `storefront` slice rides inside
 * the payloads the guest pages already load. It must cost no query (the
 * prisma mocks below expose ONLY `restaurant.findUnique`, so any other read
 * would throw) and must leave every existing field of a business with no
 * Guest pages settings exactly as it was.
 */

const none = {} as never;
const NOW = new Date('2026-10-18T06:30:00.000Z');

const baseRow = (settings: Record<string, unknown> = {}) => ({
  id: 'r-1',
  status: 'active',
  name: 'Cafe',
  slug: 'cafe',
  type: 'restaurant',
  logo: null,
  description: 'Small plates',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  enabledFeatures: ['qr-ordering'],
  address: {
    street: '1 Lane',
    city: 'Pune',
    state: 'MH',
    postalCode: '411001',
    lat: 18.5,
    lng: 73.8,
  },
  contact: { phone: '+919800000000', email: 'hi@cafe.in', website: null },
  settings: {
    ordering: { selfOrderEnabled: true, onlineOrdering: { enabled: true } },
    ...settings,
  },
});

function onlineService(findUnique: jest.Mock) {
  return new OnlineOrderService(
    { business: { findUnique } } as never,
    none,
    none,
    { isOrderPaymentConfigured: () => false } as never,
    none,
    none,
    { getCredential: jest.fn().mockResolvedValue(null) } as never,
    none,
    none,
    none,
    none,
    none,
  );
}

function tableService(findUnique: jest.Mock) {
  return new CustomerOrderService(
    { business: { findUnique } } as never,
    none,
    { getUpiSettings: jest.fn().mockResolvedValue(null) } as never,
    none,
    { isOrderPaymentConfigured: () => false } as never,
    none,
  );
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('GET order-online/:slug/config: storefront slice', () => {
  it('a business with no settings.storefront: every existing field byte-identical, storefront = defaults, one query', async () => {
    const findUnique = jest.fn().mockResolvedValue(baseRow());
    const res = await onlineService(findUnique).getOnlineConfig('cafe', NOW);
    const { storefront, ...legacy } = res;

    // The response as it was before GC1, field for field and in order.
    expect(JSON.stringify(legacy)).toBe(
      JSON.stringify({
        business: {
          id: 'r-1',
          name: 'Cafe',
          slug: 'cafe',
          type: 'restaurant',
          logo: null,
          description: 'Small plates',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          palette: 'luna',
        },
        store: {
          isOpen: true,
          nextOpenAt: null,
          closesAt: null,
          hoursConfigured: false,
        },
        onlineOrdering: {
          enabled: true,
          // Pricing v3 §3.1: added (true while the plan has online ordering).
          acceptsOrders: true,
          acceptsDelivery: legacy.onlineOrdering.acceptsDelivery,
          acceptsTakeaway: legacy.onlineOrdering.acceptsTakeaway,
          minOrderAmount: legacy.onlineOrdering.minOrderAmount,
          acceptedPaymentMethods: legacy.onlineOrdering.acceptedPaymentMethods,
          estimatedPrepTime: legacy.onlineOrdering.estimatedPrepTime,
          authEnabled: false,
          requirePhoneVerification: false,
          phoneSignIn: true,
        },
        deliveryZones: [],
        businessHours: null,
        paymentMethods: { dodo: false },
        paymentGateways: {
          stripe: { enabled: false, publishableKey: null, mode: 'test' },
          razorpay: { enabled: false, keyId: null, mode: 'test' },
          dodo: { enabled: false },
        },
      }),
    );
    expect(Object.keys(res).at(-1)).toBe('storefront');

    expect(storefront).toEqual({
      theme: {
        mode: 'auto',
        font: 'default',
        basePalette: 'luna',
        accent: null,
      },
      cover: null,
      announcement: null,
      about: 'Small plates',
      contact: {
        address: '1 Lane, Pune, MH 411001',
        map: { lat: 18.5, lng: 73.8 },
      },
      showHours: true,
      social: [],
      links: [],
      featured: null,
      recommended: true,
      quickActions: true,
      poweredBy: true,
      // Never set up: the page shows none of the identity data (GC2).
      configured: false,
      // i18n PR 4: English only until the owner offers more.
      languages: { offered: ['en'], default: 'en' },
    });
    // Phone and email are opt-in (defaults off).
    expect(DEFAULT_STOREFRONT_SETTINGS.contactVisibility).toMatchObject({
      phone: false,
      email: false,
    });

    expect(findUnique).toHaveBeenCalledTimes(1);
    const select = findUnique.mock.calls[0][0].select;
    expect(select).toMatchObject({
      settings: true,
      address: true,
      contact: true,
      timezone: true,
    });
  });

  it('applies the saved section for the online surface, still with one query', async () => {
    const cover =
      'https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/r-1/c.jpg';
    const findUnique = jest.fn().mockResolvedValue(
      baseRow({
        palette: 'ledger',
        storefront: {
          theme: { accent: '#ffd400', mode: 'dark', font: 'serif' },
          cover: { url: cover, alt: 'The terrace' },
          announcement: {
            text: 'Live music Fri 8 pm',
            surfaces: ['online'],
            endsAt: '2026-10-18',
          },
          contactVisibility: {
            phone: true,
            email: false,
            address: true,
            map: false,
            hours: false,
          },
          links: [
            {
              label: 'Full menu',
              url: 'https://cafe.in/menu.pdf',
              kind: 'menu',
            },
          ],
          featured: { title: 'Chef picks', itemIds: ['i1', 'i2'] },
        },
      }),
    );
    const { storefront } = await onlineService(findUnique).getOnlineConfig(
      'cafe',
      NOW,
    );
    expect(storefront.theme.mode).toBe('dark');
    expect(storefront.theme.basePalette).toBe('ledger');
    expect(storefront.theme.accent?.light.primaryInk).toBeDefined();
    expect(storefront.cover).toEqual({ url: cover, alt: 'The terrace' });
    expect(storefront.announcement?.text).toBe('Live music Fri 8 pm');
    expect(storefront.contact).toEqual({
      phone: '+919800000000',
      address: '1 Lane, Pune, MH 411001',
    });
    expect(storefront.showHours).toBe(false);
    expect(storefront.links).toEqual([
      { label: 'Full menu', url: 'https://cafe.in/menu.pdf', kind: 'menu' },
    ]);
    expect(storefront.featured).toEqual({
      title: 'Chef picks',
      itemIds: ['i1', 'i2'],
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});

describe('GET order-online/:slug/config: hours and "Hide hours" (GC4)', () => {
  const HOURS = {
    monday: { open: '09:00', close: '22:00', closed: false },
    tuesday: { open: '09:00', close: '22:00', closed: false },
  };

  it('leaves businessHours out once Guest pages hides the hours; open/closed still comes from `store`', async () => {
    const findUnique = jest.fn().mockResolvedValue(
      baseRow({
        businessHours: HOURS,
        storefront: { contactVisibility: { hours: false } },
      }),
    );
    const res = await onlineService(findUnique).getOnlineConfig('cafe', NOW);
    expect(res.businessHours).toBeNull();
    expect(res.storefront.showHours).toBe(false);
    // The closed-now state the ordering flow uses is server-computed.
    expect(res.store.hoursConfigured).toBe(true);
    expect(typeof res.store.isOpen).toBe('boolean');
  });

  it('keeps businessHours with hours shown, and for a business that never set Guest pages up', async () => {
    const shown = jest.fn().mockResolvedValue(
      baseRow({
        businessHours: HOURS,
        storefront: { contactVisibility: { hours: true } },
      }),
    );
    expect(
      (await onlineService(shown).getOnlineConfig('cafe', NOW)).businessHours,
    ).toEqual(HOURS);
    const untouched = jest
      .fn()
      .mockResolvedValue(baseRow({ businessHours: HOURS }));
    expect(
      (await onlineService(untouched).getOnlineConfig('cafe', NOW))
        .businessHours,
    ).toEqual(HOURS);
  });
});

describe('GET public/order/:slug: storefront slice (table surface)', () => {
  it('a business with no settings: the business block is unchanged and the slice is the table defaults', async () => {
    const findUnique = jest.fn().mockResolvedValue(baseRow());
    const res = await tableService(findUnique).getPublicBusinessInfo(
      'cafe',
      undefined,
      undefined,
      undefined,
      NOW,
    );
    expect(JSON.stringify(res.business)).toBe(
      JSON.stringify({
        id: 'r-1',
        name: 'Cafe',
        slug: 'cafe',
        type: 'restaurant',
        logo: null,
        description: 'Small plates',
        currency: 'INR',
        palette: 'luna',
        paymentMethods: { dodo: false, upi: false },
      }),
    );
    expect(Object.keys(res)).toEqual(['business', 'storefront']);
    expect(res.storefront).toEqual(
      projectStorefront(baseRow(), 'table', NOW, () => null),
    );
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('hides the cover on the QR page by default and shows a table announcement in its window', async () => {
    const findUnique = jest.fn().mockResolvedValue(
      baseRow({
        storefront: {
          cover: {
            url: 'https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/r-1/c.jpg',
            alt: '',
          },
          announcement: {
            text: 'Happy hour 5 to 7',
            surfaces: ['table'],
            startsAt: '2026-10-18',
          },
          surfaces: {
            table: { cover: false, featured: true, quickActions: false },
          },
        },
      }),
    );
    const res = await tableService(findUnique).getPublicBusinessInfo(
      'cafe',
      undefined,
      undefined,
      undefined,
      NOW,
    );
    expect(res.storefront.cover).toBeNull();
    expect(res.storefront.announcement?.text).toBe('Happy hour 5 to 7');
    expect(res.storefront.quickActions).toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  const HOURS = { Monday: { open: '11:00', close: '23:00', isClosed: false } };

  it('sends the hours and time zone for the About sheet once Guest pages is set up with hours shown (GC2)', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValue(
        baseRow({ businessHours: HOURS, storefront: { about: 'Since 1998' } }),
      );
    const res = await tableService(findUnique).getPublicBusinessInfo(
      'cafe',
      undefined,
      undefined,
      undefined,
      NOW,
    );
    expect(res.storefront.configured).toBe(true);
    expect(res).toMatchObject({
      businessHours: HOURS,
      timezone: 'Asia/Kolkata',
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('leaves the hours out with hours hidden, or before Guest pages is set up', async () => {
    for (const settings of [
      { businessHours: HOURS },
      {
        businessHours: HOURS,
        storefront: { contactVisibility: { hours: false } },
      },
    ]) {
      const res = await tableService(
        jest.fn().mockResolvedValue(baseRow(settings)),
      ).getPublicBusinessInfo('cafe', undefined, undefined, undefined, NOW);
      expect(Object.keys(res)).toEqual(['business', 'storefront']);
    }
  });
});
