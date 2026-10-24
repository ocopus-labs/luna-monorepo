// Pricing v3 P4 plan gates against a REAL database (pos_test): the cached
// access state is resolved from real subscription and grant rows.
//
// 1. A Free business: the guest home is view-only (no order action), the
//    browse menu still answers, checkout is refused with the guest-safe
//    ONLINE_ORDERING_UNAVAILABLE and writes nothing.
// 2. The same business with a `grandfather` grant for online-ordering checks
//    out (a real order row, server-priced).
// 3. A `tier:PRO` comp grant unlocks `lan-hub` for a Free business.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/pricing-v3-gates.e2e-spec.ts
import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { GuestStorefrontService } from 'src/modules/customer-order/guest-storefront.service';
import { OnlineOrderService } from 'src/modules/customer-order/online-order.service';
import {
  businessFeatureGranted,
  loadGuestFeatureState,
} from 'src/lib/billing/guest-feature';
import { deleteTestAuditRows } from './helpers/audit-maintenance';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { DeliveryGuestCheckout } from 'src/modules/delivery/delivery-guest-checkout';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((day) => [day, { open: '00:00', close: '23:59', isClosed: false }]),
);

d('pricing v3 P4 gates on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const slug = `p4-gates-${run}`;
  const none = {} as never;

  const online = () =>
    new OnlineOrderService(
      prisma,
      { emitOrderCreated: jest.fn() } as never,
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
      } as never,
      { isOrderPaymentConfigured: () => false } as never,
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
      // BND-3b: checkout's delivery port, as the delivery pack provides it.
      new DeliveryGuestCheckout({
        getZones: jest.fn().mockResolvedValue([]),
      } as never),
      { getCredential: jest.fn().mockResolvedValue(null) } as never,
      none,
      none,
      none,
      { validateAndCompute: jest.fn(), recordRedemption: jest.fn() } as never,
      none,
    );
  const checkoutBody = (key: string) =>
    ({
      orderType: 'takeaway',
      items: [{ menuItemId: 'm-tea', name: 'Masala tea', quantity: 2 }],
      customerName: 'Asha',
      customerPhone: '+919876500001',
      paymentMethod: 'cash',
      idempotencyKey: key,
    }) as never;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `p4-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `P4 Gates ${run}`,
        slug,
        type: 'cafe',
        timezone: 'Asia/Kolkata',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        // Food-type defaults: online ordering and reviews are on; no
        // subscription row = Free.
        enabledFeatures: [
          'pos',
          'orders',
          'menu',
          'online-ordering',
          'reviews',
        ],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          ordering: {
            onlineOrdering: {
              enabled: true,
              acceptsTakeaway: true,
              acceptsDelivery: false,
              minOrderAmount: 0,
              acceptedPaymentMethods: ['cash'],
            },
          },
        },
      },
    });
    // CAT-7a: the catalog is rows only.
    await seedCatalogFromBlob(prisma, businessId, {
      categories: [{ id: 'c-1', name: 'Drinks' }],
      items: [
        { id: 'm-tea', categoryId: 'c-1', name: 'Masala tea', price: 45 },
      ],
      modifierGroups: [],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.businessFeatureGrant.deleteMany({
      where: { businessId },
    });
    await prisma.order.deleteMany({ where: { businessId } });
    await prisma.customer.deleteMany({ where: { businessId } });
    await prisma.catalogHead.deleteMany({ where: { businessId } });
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('Free: view-only guest home, the menu still answers, checkout refused (guest-safe) and nothing written', async () => {
    const guest = new GuestStorefrontService(prisma);
    const home = await guest.home(slug);
    expect(home.ordering.enabled).toBe(false);
    expect(home.home.actions).not.toContain('order');
    const menu = await guest.menu(slug);
    expect(JSON.stringify(menu)).toContain('Masala tea');

    const err: unknown = await online()
      .checkout(slug, checkoutBody(`p4-free-${run}`))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(ConflictException);
    if (!(err instanceof ConflictException)) return;
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_ORDERING_UNAVAILABLE',
    });
    expect(JSON.stringify(err.getResponse())).not.toMatch(
      /FEATURE_NOT_IN_PLAN|plan|tier|upgrade/i,
    );
    expect(await prisma.order.count({ where: { businessId } })).toBe(0);
  });

  it('a grandfather grant for online-ordering: the same Free business checks out', async () => {
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'online-ordering',
        source: 'grandfather',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
        createdBy: 'test:p4-gates',
      },
    });
    const state = await loadGuestFeatureState(null, prisma, businessId);
    expect(state.tier).toBe('FREE');
    expect(state.grants).toContain('online-ordering');

    const res = await online().checkout(slug, checkoutBody(`p4-gf-${run}`));
    const row = await prisma.order.findFirst({
      where: { businessId },
      select: { id: true, pricing: true, orderSource: true },
    });
    expect(row?.id).toBe(res.order.id);
    // Server-priced: 2 × ₹45.
    expect((row?.pricing as { subtotal?: number } | null)?.subtotal).toBe(90);
    // And the home offers ordering again.
    const home = await new GuestStorefrontService(prisma).home(slug);
    expect(home.ordering.enabled).toBe(true);
  });

  it('a tier:PRO comp unlocks lan-hub for a Free business', async () => {
    const before = await loadGuestFeatureState(null, prisma, businessId);
    expect(businessFeatureGranted(before, 'lan-hub')).toBe(false);
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'tier:PRO',
        source: 'comp',
        expiresAt: new Date(Date.now() + 180 * 86_400_000),
        createdBy: 'test:p4-gates',
      },
    });
    const after = await loadGuestFeatureState(null, prisma, businessId);
    expect(after.tier).toBe('PRO');
    expect(businessFeatureGranted(after, 'lan-hub')).toBe(true);
    expect(businessFeatureGranted(after, 'accounting-integrations')).toBe(true);
    // Enterprise-only stays shut.
    expect(businessFeatureGranted(after, 'api')).toBe(false);
  });
});
