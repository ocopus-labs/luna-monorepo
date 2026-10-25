// Compliance PR-3, the retention sweeps against a REAL database (pos_test):
// one block per RETENTION_POLICY row a sweep enforces, each with a fixture
// just past its cutoff (changed) and one just inside it (untouched), plus the
// dry run (counts, writes nothing) and the RETENTION_ENABLE gate.
//
// The sweeps are platform-wide, so they also act on other old rows in
// pos_test (a throwaway database); assertions look only at this run's rows.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/retention.e2e-spec.ts
import { randomUUID } from 'crypto';
import { CATALOG_JSON_DROP_MIGRATION, RETENTION } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  InactiveGuestService,
  BusinessOffboardingService,
  RetentionService,
  DEFAULT_SWEEP_OPTIONS,
  RETAINED_GUEST_NAME,
  type SweepOptions,
} from 'src/modules/retention';
import type { MailService } from 'src/modules/mail/mail.service';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const DAY = 86_400_000;
const YEAR = 365 * DAY;
const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const RUN: SweepOptions = { ...DEFAULT_SWEEP_OPTIONS, batchSize: 50 };

d('compliance PR-3 retention sweeps on pos_test', () => {
  let prisma: PrismaService;
  let retention: RetentionService;
  const sent: string[] = [];
  const mail = {
    sendBillingNotice: (to: string) => {
      sent.push(to);
      return Promise.resolve({ success: true, suppressed: true });
    },
  } as unknown as MailService;

  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const staffId = randomUUID();
  const leftOldId = randomUUID();
  const leftNewId = randomUUID();
  const erasedOldId = randomUUID();
  const erasedNewId = randomUUID();
  const bizId = randomUUID();
  const optInBizId = randomUUID();
  const users = [
    ownerId,
    staffId,
    leftOldId,
    leftNewId,
    erasedOldId,
    erasedNewId,
  ];
  const businesses = [bizId, optInBizId];
  let n = 0;
  const uid = () => `${run}-${++n}`;

  async function order(opts: {
    createdAt: Date;
    total?: number;
    customerInfo?: object;
    businessId?: string;
    customerId?: string;
    currency?: string;
    status?: string;
    pricingTotal?: unknown;
  }) {
    const id = uid();
    return prisma.order.create({
      data: {
        orderNumber: `R-${id}`,
        invoiceNumber: `INV-${id}`,
        invoicedAt: opts.createdAt,
        status: opts.status ?? 'completed',
        businessId: opts.businessId ?? bizId,
        orderType: 'delivery',
        customerId: opts.customerId,
        customerInfo: opts.customerInfo ?? {
          name: 'Priya Guest',
          phone: '+919820000001',
          email: 'priya@example.test',
          address: { line1: '12 MG Road' },
          phoneIndex: 'idx-test',
          phoneLast4: '0001',
          trackingToken: `tt-${uid()}`,
        },
        deliveryAddress: '12 MG Road',
        deliveryNotes: 'Call on arrival',
        items: [],
        pricing: {
          subtotal: opts.total ?? 500,
          total:
            opts.pricingTotal !== undefined
              ? opts.pricingTotal
              : (opts.total ?? 500),
        } as object,
        timestamps: {},
        currency: opts.currency ?? 'INR',
        createdAt: opts.createdAt,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    retention = new RetentionService(
      prisma,
      new InactiveGuestService(prisma, mail),
      new BusinessOffboardingService(prisma),
    );
    await prisma.user.createMany({
      data: users.map((id, i) => ({
        id,
        email: `ret-${run}-${i}@example.test`,
        name: `Person ${i}`,
      })),
    });
    for (const id of businesses) {
      await prisma.business.create({
        data: {
          id,
          name: `Retention ${run}`,
          slug: `retention-${id.slice(0, 8)}-${run}`,
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings:
            id === optInBizId
              ? { privacy: { inactiveGuestEraseYears: 2 } }
              : {},
        },
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, businesses);
    await prisma.consentRecord.deleteMany({ where: { userId: { in: users } } });
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it('is off unless RETENTION_ENABLE says otherwise, and writes nothing then', async () => {
    const before = process.env.RETENTION_ENABLE;
    delete process.env.RETENTION_ENABLE;
    const spy = jest.spyOn(retention, 'run');
    await expect(retention.scheduled()).resolves.toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    if (before !== undefined) process.env.RETENTION_ENABLE = before;
  });

  describe('staff sessions: deleted 30 days after expiry', () => {
    const oldId = randomUUID();
    const newId = randomUUID();
    beforeAll(async () => {
      await prisma.session.createMany({
        data: [
          {
            id: oldId,
            token: `t-${oldId}`,
            userId: staffId,
            ipAddress: '10.0.0.1',
            expiresAt: ago(31 * DAY),
          },
          {
            id: newId,
            token: `t-${newId}`,
            userId: staffId,
            ipAddress: '10.0.0.2',
            expiresAt: ago(29 * DAY),
          },
        ],
      });
    });

    it('a dry run counts the due one and changes nothing', async () => {
      const [r] = await retention.run(NOW, {
        ...RUN,
        dryRun: true,
        only: ['staff-sessions'],
      });
      expect(r.dryRun).toBe(true);
      expect(r.due).toBeGreaterThanOrEqual(1);
      expect(r.affected).toBe(0);
      expect(
        await prisma.session.count({ where: { id: { in: [oldId, newId] } } }),
      ).toBe(2);
    });

    it('deletes past the cutoff only', async () => {
      await retention.run(NOW, { ...RUN, only: ['staff-sessions'] });
      expect(
        await prisma.session.findUnique({ where: { id: oldId } }),
      ).toBeNull();
      expect(
        await prisma.session.findUnique({ where: { id: newId } }),
      ).not.toBeNull();
    });
  });

  describe('notification logs: 90 days', () => {
    it('deletes past the cutoff only', async () => {
      const [a, b] = await Promise.all(
        [91, 89].map((days) =>
          prisma.notificationLog.create({
            data: {
              businessId: bizId,
              type: 'email',
              channel: 'resend',
              recipient: 'someone@example.test',
              body: 'Summary',
              createdAt: ago(days * DAY),
            },
          }),
        ),
      );
      await retention.run(NOW, { ...RUN, only: ['notification-logs'] });
      expect(
        await prisma.notificationLog.findUnique({ where: { id: a.id } }),
      ).toBeNull();
      expect(
        await prisma.notificationLog.findUnique({ where: { id: b.id } }),
      ).not.toBeNull();
    });
  });

  describe('receipt recipients: redacted after 90 days', () => {
    it('redacts past the cutoff only and keeps the row', async () => {
      const o = await order({ createdAt: ago(100 * DAY) });
      const [a, b] = await Promise.all(
        [91, 89].map((days) =>
          prisma.receiptDelivery.create({
            data: {
              businessId: bizId,
              orderId: o.id,
              channel: 'email',
              recipient: 'priya@example.test',
              status: 'sent',
              createdBy: staffId,
              createdAt: ago(days * DAY),
            },
          }),
        ),
      );
      await retention.run(NOW, { ...RUN, only: ['receipt-recipients'] });
      expect(
        (await prisma.receiptDelivery.findUnique({ where: { id: a.id } }))
          ?.recipient,
      ).toBe('REDACTED');
      expect(
        (await prisma.receiptDelivery.findUnique({ where: { id: b.id } }))
          ?.recipient,
      ).toBe('priya@example.test');
    });
  });

  describe('delivery contact: redacted 90 days after delivery', () => {
    it('redacts name, phone, address, pin and notes past the cutoff only', async () => {
      const make = async (days: number, status = 'delivered') => {
        const o = await order({ createdAt: ago((days + 1) * DAY) });
        return prisma.delivery.create({
          data: {
            businessId: bizId,
            orderId: o.id,
            status,
            customerAddress: '12 MG Road',
            customerPhone: '+919820000001',
            customerName: 'Priya Guest',
            latitude: 12.97,
            longitude: 77.59,
            notes: 'Gate 2',
            deliveryFee: 30,
            trackingToken: `dt-${uid()}`,
            deliveredAt: ago(days * DAY),
          },
        });
      };
      const old = await make(91);
      const recent = await make(89);
      const open = await make(200, 'in_transit');
      await retention.run(NOW, { ...RUN, only: ['delivery-contacts'] });
      const o = await prisma.delivery.findUnique({ where: { id: old.id } });
      expect(o).toMatchObject({
        customerPhone: 'REDACTED',
        customerAddress: 'REDACTED',
        customerName: null,
        latitude: null,
        longitude: null,
        notes: null,
      });
      expect(
        (await prisma.delivery.findUnique({ where: { id: recent.id } }))
          ?.customerName,
      ).toBe('Priya Guest');
      // Not finished: left alone whatever its age.
      expect(
        (await prisma.delivery.findUnique({ where: { id: open.id } }))
          ?.customerName,
      ).toBe('Priya Guest');
    });
  });

  describe('reservations and waitlist: redacted 180 days after the date', () => {
    it('redacts past the cutoff only', async () => {
      const day = (days: number) =>
        ago(days * DAY)
          .toISOString()
          .slice(0, 10);
      const res = await Promise.all(
        [182, 178].map((days) =>
          prisma.reservation.create({
            data: {
              businessId: bizId,
              customerName: 'Priya Guest',
              customerPhone: '+919820000001',
              customerEmail: 'priya@example.test',
              phoneIndex: `pi-${uid()}`,
              partySize: 2,
              reservationDate: day(days),
              reservationTime: '19:00',
              status: 'completed',
              specialRequests: 'Window seat',
            },
          }),
        ),
      );
      const wait = await Promise.all(
        [181, 179].map((days) =>
          prisma.waitlistEntry.create({
            data: {
              businessId: bizId,
              customerName: 'Priya Guest',
              customerPhone: '+919820000001',
              partySize: 2,
              position: 1,
              trackingToken: `wt-${uid()}`,
              status: 'seated',
              joinedAt: ago(days * DAY),
            },
          }),
        ),
      );
      await retention.run(NOW, { ...RUN, only: ['booking-contacts'] });
      expect(
        await prisma.reservation.findUnique({ where: { id: res[0].id } }),
      ).toMatchObject({
        customerName: RETAINED_GUEST_NAME,
        customerPhone: null,
        customerEmail: null,
        phoneIndex: null,
        specialRequests: null,
        partySize: 2,
      });
      expect(
        (await prisma.reservation.findUnique({ where: { id: res[1].id } }))
          ?.customerName,
      ).toBe('Priya Guest');
      expect(
        await prisma.waitlistEntry.findUnique({ where: { id: wait[0].id } }),
      ).toMatchObject({
        customerName: RETAINED_GUEST_NAME,
        customerPhone: null,
      });
      expect(
        (await prisma.waitlistEntry.findUnique({ where: { id: wait[1].id } }))
          ?.customerPhone,
      ).not.toBeNull();
    });
  });

  describe('order and payment guest copies: 3 years; statutory invoices keep the buyer for 8', () => {
    const past = RETENTION.orderGuestContactDays * DAY;
    it('strips old copies, keeps name and address on a ₹50,000+ invoice inside 8 years', async () => {
      const small = await order({ createdAt: ago(past + 2 * DAY), total: 500 });
      const large = await order({
        createdAt: ago(past + 2 * DAY),
        total: 60_000,
      });
      const ancient = await order({ createdAt: ago(9 * YEAR), total: 60_000 });
      const recent = await order({
        createdAt: ago(past - 2 * DAY),
        total: 500,
      });
      // Edges of the ₹50,000 rule: just under, exactly at, a foreign
      // currency, a non-numeric total, a cancelled invoice, a B2B buyer.
      const old = ago(past + 2 * DAY);
      const under = await order({ createdAt: old, total: 49_999.99 });
      const at = await order({ createdAt: old, total: 50_000 });
      const usd = await order({
        createdAt: old,
        total: 60_000,
        currency: 'USD',
      });
      const junk = await order({ createdAt: old, pricingTotal: '60k' });
      const cancelled = await order({
        createdAt: old,
        total: 60_000,
        status: 'cancelled',
      });
      const buyer = await prisma.customer.create({
        data: {
          businessId: bizId,
          name: 'Acme Traders',
          phone: '+919820099999',
          taxId: '29AAACA1234A1Z5',
          createdBy: staffId,
        },
      });
      const b2b = await order({
        createdAt: old,
        total: 4_000,
        customerId: buyer.id,
      });
      const payment = (o: {
        id: string;
        orderNumber: string;
        createdAt: Date;
      }) =>
        prisma.payment.create({
          data: {
            businessId: bizId,
            orderId: o.id,
            orderNumber: o.orderNumber,
            paymentNumber: `P-${uid()}`,
            amount: 500,
            method: 'cash',
            customerInfo: {
              name: 'Priya Guest',
              phone: '+919820000001',
              email: 'priya@example.test',
            },
            billingAddress: { line1: '12 MG Road' },
            taxDetails: {},
            createdAt: o.createdAt,
          },
        });
      const [pSmall, pLarge] = [await payment(small), await payment(large)];

      await retention.run(NOW, { ...RUN, only: ['order-guest-contacts'] });

      const get = (id: string) =>
        prisma.order.findUniqueOrThrow({ where: { id } });
      const s = await get(small.id);
      expect(s.customerInfo).toEqual({ trackingToken: expect.any(String) });
      expect(s.deliveryAddress).toBeNull();
      expect(s.deliveryNotes).toBeNull();
      expect(s.pricing).toEqual(small.pricing);

      const l = await get(large.id);
      expect(l.customerInfo).toMatchObject({
        name: 'Priya Guest',
        address: { line1: '12 MG Road' },
      });
      for (const k of ['phone', 'email', 'phoneIndex', 'phoneLast4']) {
        expect(l.customerInfo as object).not.toHaveProperty(k);
      }
      expect(l.deliveryAddress).toBe('12 MG Road');
      expect(l.deliveryNotes).toBeNull();

      // Past the 8-year invoice term the buyer goes too.
      const a = await get(ancient.id);
      expect(a.customerInfo as object).not.toHaveProperty('name');
      expect(a.deliveryAddress).toBeNull();

      const kept = async (id: string) =>
        ((await get(id)).customerInfo as Record<string, unknown>).name ===
        'Priya Guest';
      expect(await kept(under.id)).toBe(false);
      expect(await kept(at.id)).toBe(true);
      expect(await kept(usd.id)).toBe(false);
      expect(await kept(junk.id)).toBe(false);
      expect(await kept(cancelled.id)).toBe(false);
      expect(await kept(b2b.id)).toBe(true);
      expect((await get(b2b.id)).customerInfo as object).not.toHaveProperty(
        'phone',
      );

      // Invoice fields never move.
      for (const o of [small, large, ancient, at, b2b]) {
        const after = await get(o.id);
        expect({
          invoiceNumber: after.invoiceNumber,
          invoicedAt: after.invoicedAt,
          suppliedAt: after.suppliedAt,
          balanceDue: String(after.balanceDue),
          pricing: after.pricing,
          items: after.items,
          currency: after.currency,
        }).toEqual({
          invoiceNumber: o.invoiceNumber,
          invoicedAt: o.invoicedAt,
          suppliedAt: o.suppliedAt,
          balanceDue: String(o.balanceDue),
          pricing: o.pricing,
          items: o.items,
          currency: o.currency,
        });
      }

      const r = await get(recent.id);
      expect(r.customerInfo).toMatchObject({
        phone: '+919820000001',
        name: 'Priya Guest',
      });

      const ps = await prisma.payment.findUniqueOrThrow({
        where: { id: pSmall.id },
      });
      expect(ps.customerInfo).toEqual({});
      expect(ps.billingAddress).toBeNull();
      expect(Number(ps.amount)).toBe(500);
      const pl = await prisma.payment.findUniqueOrThrow({
        where: { id: pLarge.id },
      });
      expect(pl.customerInfo).toEqual({ name: 'Priya Guest' });
      expect(pl.billingAddress).toEqual({ line1: '12 MG Road' });

      // Idempotent: a second run changes none of these again.
      const snapshot = await prisma.order.findMany({
        where: { id: { in: [small.id, large.id, ancient.id] } },
        select: { id: true, customerInfo: true },
        orderBy: { id: 'asc' },
      });
      const [again] = await retention.run(NOW, {
        ...RUN,
        only: ['order-guest-contacts'],
      });
      expect(
        await prisma.order.findMany({
          where: { id: { in: [small.id, large.id, ancient.id] } },
          select: { id: true, customerInfo: true },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(snapshot);
      expect(again.dryRun).toBe(false);
    });
  });

  describe('inactive guests: off by default, 48 h notice when on', () => {
    async function guest(
      businessId: string,
      label: string,
      idleYears: number,
    ) {
      const c = await prisma.customer.create({
        data: {
          businessId,
          name: `Guest ${label}`,
          phone: `+9198200${String(++n).padStart(5, '0')}`,
          email: `${label}-${run}@example.test`,
          createdBy: staffId,
          createdAt: ago(idleYears * YEAR + DAY),
        },
      });
      await prisma.$executeRaw`UPDATE "customers" SET "updated_at" = ${ago(idleYears * YEAR + DAY)} WHERE "id" = ${c.id}`;
      return c;
    }

    it('leaves a business that has not turned it on alone', async () => {
      const c = await guest(bizId, 'off', 5);
      await retention.run(NOW, { ...RUN, only: ['inactive-guests'] });
      expect(
        (await prisma.customer.findUniqueOrThrow({ where: { id: c.id } }))
          .status,
      ).toBe('active');
    });

    it('notifies the owner first, then erases only guests idle past the setting after 48 hours', async () => {
      const idle = await guest(optInBizId, 'idle', 3);
      const active = await guest(optInBizId, 'active', 3);
      await order({
        createdAt: ago(100 * DAY),
        businessId: optInBizId,
        customerId: active.id,
      });
      const fresh = await guest(optInBizId, 'fresh', 1);

      sent.length = 0;
      await retention.run(NOW, { ...RUN, only: ['inactive-guests'] });
      expect(sent).toHaveLength(1);
      const stamped = await prisma.business.findUniqueOrThrow({
        where: { id: optInBizId },
      });
      expect(stamped.guestEraseNoticeAt).not.toBeNull();
      expect(
        (await prisma.customer.findUniqueOrThrow({ where: { id: idle.id } }))
          .status,
      ).toBe('active');

      // 47 h later: still waiting.
      const notice = stamped.guestEraseNoticeAt!;
      await retention.run(new Date(notice.getTime() + 47 * 3_600_000), {
        ...RUN,
        only: ['inactive-guests'],
      });
      expect(
        (await prisma.customer.findUniqueOrThrow({ where: { id: idle.id } }))
          .status,
      ).toBe('active');

      // 49 h later: erased, the others kept, the stamp cleared, audited.
      await retention.run(new Date(notice.getTime() + 49 * 3_600_000), {
        ...RUN,
        only: ['inactive-guests'],
      });
      const e = await prisma.customer.findUniqueOrThrow({
        where: { id: idle.id },
      });
      expect(e).toMatchObject({
        status: 'erased',
        email: null,
        phoneIndex: null,
        name: 'Erased customer',
      });
      expect(e.phone.startsWith('REDACTED-')).toBe(true);
      expect(
        (await prisma.customer.findUniqueOrThrow({ where: { id: active.id } }))
          .status,
      ).toBe('active');
      expect(
        (await prisma.customer.findUniqueOrThrow({ where: { id: fresh.id } }))
          .status,
      ).toBe('active');
      expect(
        (
          await prisma.business.findUniqueOrThrow({
            where: { id: optInBizId },
          })
        ).guestEraseNoticeAt,
      ).toBeNull();
      const audit = await prisma.auditLog.findFirst({
        where: { businessId: optInBizId, action: 'customer.retention_erase' },
      });
      expect(audit?.details).toMatchObject({ customers: 1, inactiveYears: 2 });
      expect(JSON.stringify(audit?.details)).not.toMatch(
        /Guest idle|example\.test|\+91/,
      );
    });
  });

  describe('daily-summary recipients of people who left: 30 days', () => {
    it('deletes the departed past the cutoff, keeps the owner and recent leavers', async () => {
      await prisma.businessUser.createMany({
        data: [
          {
            businessId: bizId,
            userId: leftOldId,
            role: 'staff',
            status: 'removed',
            removedAt: ago(31 * DAY),
          },
          {
            businessId: bizId,
            userId: leftNewId,
            role: 'staff',
            status: 'removed',
            removedAt: ago(29 * DAY),
          },
          { businessId: bizId, userId: staffId, role: 'manager' },
        ],
      });
      const rec = (userId: string) =>
        prisma.notificationRecipient.create({
          data: {
            businessId: bizId,
            userId,
            createdById: ownerId,
            channel: 'email',
            status: 'active',
            createdAt: ago(400 * DAY),
          },
        });
      const [o, nw, st, ow] = [
        await rec(leftOldId),
        await rec(leftNewId),
        await rec(staffId),
        await rec(ownerId),
      ];
      await retention.run(NOW, { ...RUN, only: ['departed-recipients'] });
      const left = await prisma.notificationRecipient.findMany({
        where: { id: { in: [o.id, nw.id, st.id, ow.id] } },
        select: { id: true },
      });
      expect(left.map((r) => r.id).sort()).toEqual(
        [nw.id, st.id, ow.id].sort(),
      );
    });
  });

  describe('consent records: while the account exists, then 3 years', () => {
    it('deletes the records of accounts erased more than 3 years ago, and their assistant agreements', async () => {
      const term = RETENTION.consentProofYears * YEAR;
      await prisma.user.update({
        where: { id: erasedOldId },
        data: { anonymizedAt: ago(term + DAY) },
      });
      await prisma.user.update({
        where: { id: erasedNewId },
        data: { anonymizedAt: ago(term - DAY) },
      });
      const make = (userId: string) =>
        prisma.consentRecord.create({
          data: { userId, consentType: 'notice_ack', granted: true },
        });
      const [a, b, live] = [
        await make(erasedOldId),
        await make(erasedNewId),
        await make(staffId),
      ];
      await prisma.agentConsent.create({
        data: {
          businessId: bizId,
          userId: erasedNewId,
          version: '1',
          providers: [],
        },
      });
      await retention.run(NOW, { ...RUN, only: ['consent-records'] });
      expect(
        await prisma.consentRecord.findUnique({ where: { id: a.id } }),
      ).toBeNull();
      expect(
        await prisma.consentRecord.findUnique({ where: { id: b.id } }),
      ).not.toBeNull();
      expect(
        await prisma.consentRecord.findUnique({ where: { id: live.id } }),
      ).not.toBeNull();
      expect(
        await prisma.agentConsent.count({ where: { userId: erasedNewId } }),
      ).toBe(0);
    });
  });

  describe('audit logs: at least 1 year, purged after 2 through the chain purge', () => {
    it('purges the sealed prefix older than 2 years and the chain still verifies', async () => {
      const at = [3 * YEAR, 2 * YEAR + 30 * DAY, 2 * YEAR - 30 * DAY, 30 * DAY];
      for (const ms of at) {
        await prisma.auditLog.create({
          data: {
            businessId: bizId,
            userId: staffId,
            action: 'order.create',
            resource: 'order',
            details: {},
            createdAt: ago(ms),
          },
        });
      }
      await prisma.$queryRaw`SELECT "audit_chain_seal"(${bizId}, 1000)`;
      const before = await prisma.auditLog.count({
        where: { businessId: bizId },
      });

      // A legal hold stops it.
      await prisma.business.update({
        where: { id: bizId },
        data: { legalHoldUntil: new Date(NOW.getTime() + DAY) },
      });
      await retention.run(NOW, { ...RUN, only: ['audit-logs'] });
      expect(
        await prisma.auditLog.count({ where: { businessId: bizId } }),
      ).toBe(before);
      await prisma.business.update({
        where: { id: bizId },
        data: { legalHoldUntil: null },
      });

      await retention.run(NOW, { ...RUN, only: ['audit-logs'] });
      const left = await prisma.auditLog.findMany({
        where: { businessId: bizId },
        select: { createdAt: true },
      });
      const cut = ago(RETENTION.auditPurgeDays * DAY).getTime();
      expect(left.length).toBe(before - 2);
      expect(left.every((r) => r.createdAt.getTime() >= cut)).toBe(true);
      const [verify] = await prisma.$queryRaw<
        { broken_reason: string | null }[]
      >`
        SELECT * FROM "audit_chain_verify"(${bizId})`;
      expect(verify.broken_reason ?? null).toBeNull();
    });
  });

  describe('catalog backfill leftovers: 30 days after CAT-7b', () => {
    it('deletes them only once the column drop is 30 days old', async () => {
      const [mig] = await prisma.$queryRaw<{ finished_at: Date | null }[]>`
        SELECT finished_at FROM "_prisma_migrations"
        WHERE migration_name = ${CATALOG_JSON_DROP_MIGRATION}`;
      // pos_test carries CAT-7b (migrations go to both dev DBs).
      expect(mig?.finished_at).toBeInstanceOf(Date);
      const dropped = mig.finished_at.getTime();
      const path = `retention-e2e:${run}`;
      await prisma.$executeRaw`
        INSERT INTO catalog_backfill_leftovers (business_id, path, value)
        VALUES (${bizId}, ${path}, '{"k":1}'::jsonb)`;
      const mine = async () =>
        Number(
          (
            await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM catalog_backfill_leftovers
              WHERE business_id = ${bizId} AND path = ${path}`
          )[0].n,
        );
      const at = (days: number) => new Date(dropped + days * DAY);
      const term = RETENTION.catalogBackfillLeftoverDays;

      // Inside the term: nothing due, the row stays.
      const [early] = await retention.run(at(term - 1), {
        ...RUN,
        only: ['catalog-leftovers'],
      });
      expect(early).toMatchObject({ sweep: 'catalog-leftovers', due: 0 });
      expect(await mine()).toBe(1);

      // Past it: a dry run counts and keeps; the real run deletes.
      const [dry] = await retention.run(at(term + 1), {
        ...RUN,
        dryRun: true,
        only: ['catalog-leftovers'],
      });
      expect(dry.due).toBeGreaterThanOrEqual(1);
      expect(dry.affected).toBe(0);
      expect(await mine()).toBe(1);
      const [done] = await retention.run(at(term + 1), {
        ...RUN,
        only: ['catalog-leftovers'],
      });
      expect(done.affected).toBeGreaterThanOrEqual(1);
      expect(await mine()).toBe(0);
    });
  });
});
