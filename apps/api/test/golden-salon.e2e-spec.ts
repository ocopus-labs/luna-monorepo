// FND-0a golden net: the salon path against a REAL database (pos_test),
// through the real AppointmentService, MenuService and OrderService
// (helpers/golden-services.ts). Freezes today's outputs for the foundations
// PRs (rename, relational catalog, order core).
//
// Booking → checkout: the order line prices come from the catalog at
// checkout, never from the booking's snapshot. A price raised after booking
// is charged at the new price and reported back as a price change; a service
// 86'd after booking is still billed (the work was done); the stylist's
// commission follows the line.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-salon.e2e-spec.ts
import { randomUUID } from 'crypto';
import { getDefaultFeatures } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AppointmentService } from 'src/modules/appointment/appointment.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import { seedCatalogFromBlob } from './helpers/seed-catalog';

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

const SALON_MENU = {
  categories: [{ id: 'c-hair', name: 'Hair', isActive: true }],
  items: [
    {
      id: 's-cut',
      categoryId: 'c-hair',
      name: 'Haircut',
      price: 500,
      isAvailable: true,
      durationMinutes: 30,
      requiresResource: true,
    },
    {
      id: 's-beard',
      categoryId: 'c-hair',
      name: 'Beard trim',
      price: 199,
      isAvailable: true,
      durationMinutes: 15,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('FND-0a golden salon flow on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let appointments: AppointmentService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const stylistUserId = randomUUID();
  const stylistId = randomUUID();
  const chairId = randomUUID();
  const businessId = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    appointments = new AppointmentService(prisma, s.menu, s.orders, s.audit);
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `golden-s-${run}@example.test`, name: 'Owner' },
        {
          id: stylistUserId,
          email: `golden-s-${run}-st@example.test`,
          name: 'Stylist',
        },
      ],
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Golden Salon ${run}`,
        slug: `golden-s-${run}`,
        type: 'salon',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: getDefaultFeatures('salon'),
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 18,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
        },
      },
    });
    await prisma.businessUser.createMany({
      data: [
        { businessId, userId: ownerId, role: 'restaurant_owner' },
        {
          id: stylistId,
          businessId,
          userId: stylistUserId,
          role: 'staff',
          commissionType: 'percentage',
          commissionValue: 10,
        },
      ],
    });
    await prisma.resource.create({
      data: { id: chairId, businessId, name: 'Chair 1' },
    });
    // CAT-7a: the catalog is rows only.
    const menu = await seedCatalogFromBlob(prisma, businessId, SALON_MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, SALON_MENU);
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, stylistUserId] } },
    });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  it('booking → checkout: the order is priced from the catalog at checkout', async () => {
    const booked = await appointments.create(businessId, ownerId, {
      date: '2030-01-15',
      startTime: '10:00',
      staffId: stylistId,
      services: [{ menuItemId: 's-cut' }, { menuItemId: 's-beard' }],
    });
    expect(booked).toMatchObject({
      status: 'scheduled',
      staffId: stylistId,
      // The haircut needs a chair: picked server-side.
      resourceId: chairId,
      services: [
        {
          menuItemId: 's-cut',
          name: 'Haircut',
          price: 500,
          durationMinutes: 30,
        },
        {
          menuItemId: 's-beard',
          name: 'Beard trim',
          price: 199,
          durationMinutes: 15,
        },
      ],
    });
    // 10:00 IST for 45 minutes.
    expect(booked.startAt.toISOString()).toBe('2030-01-15T04:30:00.000Z');
    expect(booked.endAt.toISOString()).toBe('2030-01-15T05:15:00.000Z');

    // After booking: the haircut goes up, the beard trim is 86'd.
    await s.menu.updateItem(businessId, 's-cut', { price: 550 }, ownerId);
    await s.menu.updateItem(
      businessId,
      's-beard',
      { isAvailable: false },
      ownerId,
    );

    // Not before the work is done.
    await expect(
      appointments.checkout(businessId, ownerId, 'Owner', booked.id),
    ).rejects.toThrow(/Only a completed appointment/);
    for (const status of ['checked_in', 'in_progress', 'completed']) {
      await appointments.updateStatus(businessId, ownerId, booked.id, status);
    }

    const res = await appointments.checkout(
      businessId,
      ownerId,
      'Owner',
      booked.id,
    );
    expect(res.priceChanges).toEqual([
      {
        menuItemId: 's-cut',
        name: 'Haircut',
        bookedPrice: 500,
        chargedPrice: 550,
      },
    ]);

    const order = await prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId },
    });
    expect(order).toMatchObject({
      // ORD-1: an appointment's checkout is a `service` order: no kitchen
      // (every line ready to serve) and the direct flow (stays `active`).
      orderType: 'service',
      status: 'active',
      orderSource: 'appointment',
      paymentStatus: 'pending',
      currency: 'INR',
    });
    const lines = order.items as Array<{
      menuItemId: string;
      name: string;
      quantity: number;
      basePrice: number;
      totalPrice: number;
      taxRate: number;
    }>;
    expect(
      (lines as Array<{ status?: string; readyToServe?: boolean }>).map((l) => [
        l.status,
        l.readyToServe,
      ]),
    ).toEqual([
      ['ready', true],
      ['ready', true],
    ]);
    expect(
      lines.map((l) => [
        l.menuItemId,
        l.name,
        l.quantity,
        l.basePrice,
        l.totalPrice,
        l.taxRate,
      ]),
    ).toEqual([
      // The catalog's price now (550), not the booking's (500).
      ['s-cut', 'Haircut', 1, 550, 550, 18],
      // Unavailable now, still billed: the work was performed.
      ['s-beard', 'Beard trim', 1, 199, 199, 18],
    ]);
    const pricing = order.pricing as {
      subtotal: number;
      taxAmount: number;
      total: number;
      serviceCharge: number;
      taxBreakdown: { componentTotals: Record<string, number> };
    };
    // GST 18 % intra-state, CGST/SGST 9 % each per line:
    // 550 → 49.50 + 49.50; 199 → 17.91 + 17.91.
    expect(pricing).toMatchObject({
      subtotal: 749,
      serviceCharge: 0,
      taxAmount: 134.82,
      total: 883.82,
      taxBreakdown: { componentTotals: { CGST: 67.41, SGST: 67.41 } },
    });
    expect(Number(order.balanceDue)).toBe(883.82);

    // The appointment points at its order (claimed in the order transaction).
    const after = await prisma.appointment.findFirstOrThrow({
      where: { id: booked.id, businessId },
    });
    expect(after.orderId).toBe(order.id);

    // Commission follows the line: 10 % of each line, to the stylist.
    const commissions = await prisma.staffCommission.findMany({
      where: { businessId, orderId: order.id },
      orderBy: { amount: 'desc' },
    });
    expect(
      commissions.map((c) => ({
        businessUserId: c.businessUserId,
        appointmentId: c.appointmentId,
        menuItemId: c.menuItemId,
        basisAmount: Number(c.basisAmount),
        rateType: c.rateType,
        rateValue: Number(c.rateValue),
        amount: Number(c.amount),
        source: c.source,
      })),
    ).toEqual([
      {
        businessUserId: stylistId,
        appointmentId: booked.id,
        menuItemId: 's-cut',
        basisAmount: 550,
        rateType: 'percentage',
        rateValue: 10,
        amount: 55,
        source: 'staff',
      },
      {
        businessUserId: stylistId,
        appointmentId: booked.id,
        menuItemId: 's-beard',
        basisAmount: 199,
        rateType: 'percentage',
        rateValue: 10,
        amount: 19.9,
        source: 'staff',
      },
    ]);

    // A second checkout is refused; no second order.
    await expect(
      appointments.checkout(businessId, ownerId, 'Owner', booked.id),
    ).rejects.toThrow(/already been checked out/);
    expect(await prisma.order.count({ where: { businessId } })).toBe(1);
  });
});
