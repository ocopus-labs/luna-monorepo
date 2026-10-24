/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method -- jest mock calls and decorator metadata reads */
import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/inventory/stock-availability.service', () => ({
  StockAvailabilityService: class StockAvailabilityService {},
}));

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { STOREFRONT_PREVIEW_PLAN } from '@ocopus/domain';
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import {
  freeGuestAccess,
  grantedGuestAccess,
} from 'src/lib/billing/guest-feature.testing';
import { publicStorefront } from 'src/lib/storefront';
import { GuestStorefrontController } from './guest-storefront.controller';
import { GuestStorefrontService } from './guest-storefront.service';
import { projectPublicMenu } from './public-menu';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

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
 * CX1 (consumer-pages-plan v2 §4): the business home, the browse menu and
 * the dish page work with online ordering on or off, stay closed for a
 * suspended or deleted business, read only the slug's business, and carry
 * no data the owner didn't choose to show.
 */

const NOW = new Date('2026-10-21T08:00:00Z'); // 13:30 in Kolkata

const MENU = {
  categories: [
    { id: 'c1', name: 'Starters', isActive: true },
    { id: 'c2', name: 'Hidden', isActive: false },
    { id: 'c3', name: 'Mains' },
  ],
  items: [
    {
      id: 'i1',
      categoryId: 'c1',
      name: 'Samosa',
      price: 40,
      isVegetarian: true,
    },
    {
      id: 'i2',
      categoryId: 'c1',
      name: 'Pakora',
      price: 60,
      isAvailable: false,
    },
    { id: 'i3', categoryId: 'c2', name: 'Secret', price: 99 },
    {
      id: 'i4',
      categoryId: 'c3',
      name: 'Thali',
      price: 220,
      translations: { hi: { name: 'थाली' } },
      tags: ['popular'],
    },
  ],
};

interface Biz {
  status?: string;
  settings?: Record<string, unknown>;
  contact?: Record<string, unknown>;
  address?: Record<string, unknown>;
  features?: string[];
}

function business(b: Biz = {}) {
  return {
    status: b.status ?? 'active',
    id: 'biz-1',
    name: 'Apla Adda',
    slug: 'apla-adda',
    type: 'restaurant',
    logo: null,
    description: 'Neighbourhood bistro',
    settings: b.settings ?? {},
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    enabledFeatures: b.features ?? ['online-ordering'],
    address: b.address ?? {
      street: '12 MG Road',
      city: 'Pune',
      coordinates: { lat: 18.52, lng: 73.85 },
    },
    contact: b.contact ?? {
      phone: '+919876543210',
      email: 'hi@apla.in',
    },
  };
}

const orderingOn = {
  ordering: {
    onlineOrdering: {
      enabled: true,
      acceptsDelivery: true,
      acceptsTakeaway: true,
    },
  },
};

function setup(b: Biz | null = {}, menu: unknown = MENU) {
  const row = b === null ? null : business(b);
  const prisma = withStaleCatalogReads({
    business: { findUnique: jest.fn().mockResolvedValue(row) },
    catalogHead: {
      findFirst: jest
        .fn()
        .mockResolvedValue(menu ? { categories: menu } : null),
    },
    menuItemReview: {
      groupBy: jest
        .fn()
        // CX8: grouped by item and rating (stars and thumbs stored 5/1):
        // 6×5 + 3×4 + 3×3 over 12 = 4.25 → 4.3, 9 of 12 liked = 75 %.
        .mockResolvedValue([
          { menuItemId: 'i4', rating: 5, _count: { _all: 6 } },
          { menuItemId: 'i4', rating: 4, _count: { _all: 3 } },
          { menuItemId: 'i4', rating: 3, _count: { _all: 3 } },
        ]),
    },
    businessReview: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { rating: 23 }, _count: { _all: 5 } }),
    },
  });
  const service = new GuestStorefrontService(prisma as never);
  return { service, prisma };
}

describe('GuestStorefrontService.home', () => {
  it('ordering on, nothing saved: `/<slug>` opens ordering, every working action offered', async () => {
    const { service, prisma } = setup({ settings: orderingOn });
    const res = await service.home('apla-adda', NOW);
    expect(res.home).toEqual({
      landing: 'order',
      actions: ['order', 'menu', 'directions'],
    });
    expect(res.ordering).toEqual({
      enabled: true,
      acceptsDelivery: true,
      acceptsTakeaway: true,
    });
    expect(res.reviews).toEqual({
      public: false,
      dishRatings: false,
      summary: null,
    });
    expect(res.business).toMatchObject({
      id: 'biz-1',
      slug: 'apla-adda',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    });
    // One query: the business row. No menu read for the home.
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.business.findUnique.mock.calls[0][0].where).toEqual({
      slug: 'apla-adda',
    });
    expect(prisma.catalogHead.findFirst).not.toHaveBeenCalled();
  });

  it('ordering off: the home, never a dead end; no order action, delivery/takeaway off', async () => {
    const { service } = setup({
      settings: {
        ordering: {
          onlineOrdering: {
            enabled: false,
            acceptsDelivery: true,
            acceptsTakeaway: true,
          },
        },
        storefront: { home: { landing: 'order', hidden: [] } },
      },
    });
    const res = await service.home('apla-adda', NOW);
    expect(res.home.landing).toBe('home');
    expect(res.home.actions).not.toContain('order');
    expect(res.ordering).toEqual({
      enabled: false,
      acceptsDelivery: false,
      acceptsTakeaway: false,
    });
  });

  it('owner choices: landing home, hidden actions, phone shown, public reviews', async () => {
    const { service, prisma: setupPrisma } = setup({
      settings: {
        ...orderingOn,
        storefront: {
          contactVisibility: {
            phone: true,
            email: false,
            address: true,
            map: true,
            hours: true,
          },
          home: { landing: 'home', hidden: ['directions'] },
          reviews: { public: true, dishReviews: false },
        },
      },
    });
    const prisma = setupPrisma;
    const res = await service.home('apla-adda', NOW);
    expect(res.home).toEqual({
      landing: 'home',
      actions: ['order', 'menu', 'reviews', 'call'],
    });
    // CX8: the rating line from public, not hidden reviews only.
    expect(res.reviews).toEqual({
      public: true,
      dishRatings: false,
      summary: { average: 4.6, count: 5 },
    });
    expect(prisma.businessReview.aggregate.mock.calls[0][0].where).toEqual({
      businessId: 'biz-1',
      visibility: 'public',
      hiddenAt: null,
    });
    expect((res.storefront as any).contact.phone).toBe('+919876543210');
  });

  it('never carries contact the owner hides, nor any home/reviews settings inside the storefront slice', async () => {
    const { service } = setup({
      settings: {
        storefront: {
          contactVisibility: {
            phone: false,
            email: false,
            address: false,
            map: false,
            hours: false,
          },
          home: { landing: 'home', hidden: [] },
        },
        businessHours: { monday: { open: '09:00', close: '22:00' } },
      },
    });
    const res = await service.home('apla-adda', NOW);
    const json = JSON.stringify(res);
    expect(json).not.toContain('+919876543210');
    expect(json).not.toContain('hi@apla.in');
    expect(json).not.toContain('MG Road');
    expect(res.home.actions).toEqual(['menu']);
    // Hours hidden (GC4) → left out, as in the online config.
    expect(res.businessHours).toBeNull();
    expect(Object.keys(res.storefront)).not.toContain('home');
    expect(Object.keys(res.storefront)).not.toContain('reviews');
  });

  it('a suspended business is closed (403); an unknown or deleted one is 404', async () => {
    await expect(
      setup({ status: 'suspended' }).service.home('x', NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup(null).service.home('x', NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      setup({ status: 'deleted' }).service.home('x', NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('GuestStorefrontService.menu', () => {
  it('works with online ordering off: active categories, sold-out kept and last, ratings and translations', async () => {
    const { service, prisma } = setup({ settings: {} });
    const res = await service.menu('apla-adda');
    expect(res.categories.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(res.categories[0].items.map((i) => [i.id, i.isAvailable])).toEqual([
      ['i1', true],
      ['i2', false],
    ]);
    expect(res.categories[1].items[0]).toMatchObject({
      id: 'i4',
      avgRating: 4.3,
      reviewCount: 12,
      likedPercent: 75,
      // `tags` was a legacy blob-only key: the rows never carried it (CAT-2
      // kept it as a leftover), so guests have had none since CAT-5.
      tags: [],
    });
    // Tenant: every read keyed on the slug's business id.
    expect(prisma.catalogHead.findFirst.mock.calls[0][0].where).toEqual({
      businessId: 'biz-1',
    });
    expect(prisma.menuItemReview.groupBy.mock.calls[0][0].where).toEqual({
      businessId: 'biz-1',
      hiddenAt: null,
    });
  });

  it('is the same projection as the online menu (one code path)', async () => {
    const { service, prisma } = setup({ settings: orderingOn });
    const browse = await service.menu('apla-adda');
    const online = await projectPublicMenu(
      { prisma: prisma as never },
      business({ settings: orderingOn }),
    );
    expect(browse).toEqual(online);
  });

  it('an empty business has an empty menu', async () => {
    const { service } = setup({}, null);
    await expect(service.menu('apla-adda')).resolves.toEqual({
      categories: [],
    });
  });

  it('is closed for a suspended business', async () => {
    await expect(
      setup({ status: 'suspended' }).service.menu('x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('GuestStorefrontService.item', () => {
  it('returns the dish in the menu shape with its category, rating narrowed to the dish', async () => {
    const { service, prisma } = setup();
    const res = await service.item('apla-adda', 'i4');
    expect(res.item).toMatchObject({
      id: 'i4',
      name: 'Thali',
      price: 220,
      avgRating: 4.3,
      isAvailable: true,
    });
    expect(res.category).toEqual({
      id: 'c3',
      name: 'Mains',
      description: undefined,
      image: undefined,
    });
    expect(prisma.menuItemReview.groupBy.mock.calls[0][0].where).toEqual({
      businessId: 'biz-1',
      hiddenAt: null,
      menuItemId: 'i4',
    });
  });

  it('a sold-out dish still has its page, flagged', async () => {
    const { service } = setup();
    await expect(service.item('apla-adda', 'i2')).resolves.toMatchObject({
      item: { id: 'i2', isAvailable: false },
    });
  });

  it.each([
    ['an unknown dish', 'nope'],
    ['a dish in a hidden category', 'i3'],
  ])('404s %s with MENU_ITEM_NOT_FOUND', async (_, id) => {
    const { service } = setup();
    const err = await service.item('apla-adda', id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as NotFoundException).getResponse()).toMatchObject({
      code: 'MENU_ITEM_NOT_FOUND',
    });
  });

  it('refuses an overlong id without reading the menu', async () => {
    const { service, prisma } = setup();
    await expect(
      service.item('apla-adda', 'x'.repeat(65)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.catalogHead.findFirst).not.toHaveBeenCalled();
  });

  it("another business's dish id is not found on this business", async () => {
    const { service, prisma } = setup(
      {},
      { categories: MENU.categories, items: [] },
    );
    await expect(service.item('apla-adda', 'i4')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.catalogHead.findFirst.mock.calls[0][0].where).toEqual({
      businessId: 'biz-1',
    });
  });
});

describe('the online config stays byte-identical (CX1 acceptance)', () => {
  it('home and reviews settings never reach the public storefront slice', () => {
    const plain = publicStorefront(
      business({ settings: { storefront: { about: 'Hi' } } }),
      'online',
      STOREFRONT_PREVIEW_PLAN,
      NOW,
    );
    const withHome = publicStorefront(
      business({
        settings: {
          storefront: {
            about: 'Hi',
            home: { landing: 'home', hidden: ['call'] },
            reviews: { public: true, dishReviews: true },
          },
        },
      }),
      'online',
      STOREFRONT_PREVIEW_PLAN,
      NOW,
    );
    expect(withHome).toEqual(plain);
  });
});

describe('GuestStorefrontController throttles (GUEST_THROTTLE)', () => {
  const routes = ['home', 'menu', 'item'] as const;
  // QA-7: per guest device 5 / 2 s, per IP + business 600 / min, per IP 1,800 / min.
  it.each(routes)('%s: per device, per IP + business, per IP', (route) => {
    const handler = GuestStorefrontController.prototype[route];
    const meta = (k: string): unknown => Reflect.getMetadata(k, handler);
    const ctx = (headers: Record<string, string>) => ({
      switchToHttp: () => ({ getRequest: () => ({ headers }) }),
    });
    const shortLimit = meta('THROTTLER:LIMITshort') as (c: unknown) => number;
    expect(shortLimit(ctx({ 'x-device-id': 'd'.repeat(20) }))).toBe(5);
    expect(meta('THROTTLER:TTLshort')).toBe(2000);
    expect(meta('THROTTLER:LIMITmedium')).toBe(600);
    expect(meta('THROTTLER:TTLmedium')).toBe(60000);
    expect(meta('THROTTLER:LIMITlong')).toBe(1800);
    expect(meta('THROTTLER:TRACKERlong')).toBeUndefined();
    const tracker = meta('THROTTLER:TRACKERshort') as (
      req: unknown,
    ) => Promise<string>;
    return expect(
      tracker({
        ip: '1.2.3.4',
        params: { slug: 'Apla-Adda' },
        headers: { 'x-device-id': 'd'.repeat(20) },
      }),
    ).resolves.toBe(`1.2.3.4|slug:apla-adda|guest:${'d'.repeat(20)}`);
  });
});

describe('GuestStorefrontService.home: "Book a table" (CX12)', () => {
  const bookingOn = { onlineBooking: { enabled: true } };

  it('offered when the reservations feature and Settings › Online bookings are both on', async () => {
    const { service, prisma } = setup({
      settings: { ...orderingOn, ...bookingOn },
      features: ['online-ordering', 'reservations'],
    });
    const res = await service.home('apla-adda', NOW);
    expect(res.home.actions).toEqual(['order', 'menu', 'book', 'directions']);
    // Still one query keyed on the slug: the feature list rides the same row.
    const select = prisma.business.findUnique.mock.calls[0][0].select;
    expect(select.enabledFeatures).toBe(true);
  });

  it('not offered with the setting on but the reservations feature off', async () => {
    const { service } = setup({ settings: { ...orderingOn, ...bookingOn } });
    const res = await service.home('apla-adda', NOW);
    expect(res.home.actions).not.toContain('book');
  });

  it('not offered with the feature on but online bookings off (the default)', async () => {
    const { service } = setup({
      settings: orderingOn,
      features: ['online-ordering', 'reservations'],
    });
    const res = await service.home('apla-adda', NOW);
    expect(res.home.actions).not.toContain('book');
  });

  it('the owner can hide it like any other action', async () => {
    const { service } = setup({
      settings: {
        ...orderingOn,
        ...bookingOn,
        storefront: { home: { hidden: ['book'] } },
      },
      features: ['online-ordering', 'reservations'],
    });
    const res = await service.home('apla-adda', NOW);
    expect(res.home.actions).not.toContain('book');
  });
});

/**
 * Pricing v3 §3.1/3.3/3.4 (PLANS §10: Free guest page is view-only): the home
 * offers no order, booking or review on Free; the menu and contact stay.
 */
describe('GuestStorefrontService.home: pricing v3 view-only on Free', () => {
  const mockedAccess = jest.mocked(loadGuestFeatureState);
  const all = {
    settings: {
      ...orderingOn,
      onlineBooking: { enabled: true },
      storefront: { reviews: { public: true } },
    },
    features: ['online-ordering', 'reservations', 'online-bookings', 'reviews'],
  };
  afterEach(() => {
    mockedAccess.mockReset();
    mockedAccess.mockImplementation(() =>
      Promise.resolve(grantedGuestAccess()),
    );
  });

  it('Free: ordering off, no order/book/reviews actions, reviews private; menu and directions stay', async () => {
    mockedAccess.mockResolvedValue(
      freeGuestAccess({ enabledFeatures: all.features }),
    );
    const { service } = setup(all);
    const res = await service.home('apla-adda', NOW);
    expect(res.ordering).toEqual({
      enabled: false,
      acceptsDelivery: false,
      acceptsTakeaway: false,
    });
    expect(res.home.actions).not.toContain('order');
    expect(res.home.actions).not.toContain('book');
    expect(res.home.actions).not.toContain('reviews');
    expect(res.home.actions).toContain('menu');
    expect(res.reviews).toMatchObject({
      public: false,
      dishRatings: false,
      summary: null,
    });
  });

  it('grandfather grants keep each channel the business was running', async () => {
    mockedAccess.mockResolvedValue(
      freeGuestAccess({
        enabledFeatures: all.features,
        grants: ['online-ordering', 'online-bookings'],
      }),
    );
    const { service } = setup(all);
    const res = await service.home('apla-adda', NOW);
    expect(res.ordering.enabled).toBe(true);
    expect(res.home.actions).toEqual(expect.arrayContaining(['order', 'book']));
    expect(res.reviews.public).toBe(false);
  });
});
