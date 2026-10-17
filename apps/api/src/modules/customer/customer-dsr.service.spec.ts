import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerDsrService, eraseKey, sameName } from './customer-dsr.service';
import { encryptField, encryptJsonField } from 'src/lib/crypto';

/**
 * Per-business data-subject requests (customers-brief §10, BE-CUS-15).
 *
 * Erase must, in ONE transaction: withdraw consent (events kept), post a
 * keyed loyalty `erase` row to zero (a ledger movement, not a silent
 * overwrite), redact the order/payment/delivery/receipt copies, crypto-erase
 * the row and unlink the end-customer account; the audit row says what
 * happened without saying who the customer was. Export returns the decrypted
 * profile and every section, and is audited too.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const MANAGER = { userId: 'u-m', role: 'manager' };

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

function makeMocks(
  opts: {
    customer?: Record<string, unknown> | null;
    points?: number;
    account?: boolean;
  } = {},
) {
  const customer =
    opts.customer === undefined
      ? {
          id: 'c-1',
          restaurantId: 'r-1',
          name: 'Asha  Rao',
          phone: encryptField('+919876543210'),
          email: encryptField('asha@x.in'),
          address: encryptJsonField({ city: 'Pune' }),
          taxId: encryptField('27ABCDE1234F1Z5'),
          tags: ['vip'],
          notes: 'Window seat',
          status: 'active',
          mergedIntoId: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-02-01T00:00:00Z'),
        }
      : opts.customer;
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    loyaltyAccount: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.account === false ? null : { id: 'la-1' }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'la-1', points: opts.points ?? 420 }),
      update: jest.fn().mockResolvedValue({}),
    },
    loyaltyTransaction: {
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    couponRedemption: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    campaignRecipient: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    order: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'o-1', restaurantId: 'r-1' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    delivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    receiptDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    customer: {
      update: jest.fn().mockResolvedValue({}),
      // The phone blind index the reservation/waitlist redaction matches on.
      findMany: jest
        .fn()
        .mockResolvedValue([{ restaurantId: 'r-1', phoneIndex: 'idx-1' }]),
    },
    reservation: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    waitlistEntry: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    customer: { findFirst: jest.fn().mockResolvedValue(customer) },
    campaignRecipient: {
      findMany: jest.fn().mockResolvedValue([
        {
          status: 'sent',
          sentAt: new Date('2026-10-02T06:00:00Z'),
          excludedReason: null,
          createdAt: new Date('2026-10-02T05:59:00Z'),
          campaign: { name: 'Diwali thali' },
        },
      ]),
    },
    couponRedemption: {
      findMany: jest.fn().mockResolvedValue([
        {
          orderId: 'o-1',
          discountAmount: '45.00',
          releasedAt: null,
          releaseReason: null,
          createdAt: new Date('2026-10-01T10:00:00Z'),
          coupon: { code: 'WELCOME10' },
        },
      ]),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Chai Point' }),
    },
    loyaltyAccount: {
      findFirst: jest.fn().mockResolvedValue({
        points: 420,
        lifetimePoints: 900,
        loyaltyTier: { name: 'Silver' },
        transactions: [
          { type: 'earn', points: 420, balance: 420, orderId: 'o-1' },
        ],
      }),
    },
    order: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'o-1',
          orderNumber: 'ORD-1',
          orderType: 'dine_in',
          status: 'completed',
          paymentStatus: 'paid',
          pricing: { total: 512.5 },
          createdAt: new Date(),
        },
      ]),
    },
    appointment: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const consents = {
    withdrawAllForErase: jest.fn().mockResolvedValue(1),
    list: jest.fn().mockResolvedValue({
      consents: [{ channel: 'email', state: 'granted' }],
      events: [{ id: 'e-1' }],
    }),
  };
  const service = new CustomerDsrService(prisma as any, consents as any);
  return { service, prisma, tx, consents };
}

describe('sameName', () => {
  it.each([
    ['Asha Rao', 'asha rao'],
    ['  Asha   Rao ', 'Asha Rao'],
    ['ASHA\tRAO', 'asha rao'],
  ])('%j matches %j', (a, b) => expect(sameName(a, b)).toBe(true));

  it.each([
    ['Asha Rao', 'Asha R'],
    ['Asha Rao', 'AshaRao'],
  ])('%j does not match %j', (a, b) => expect(sameName(a, b)).toBe(false));
});

describe('CustomerDsrService', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('erase refusals', () => {
    it('a name mismatch → 422 ERASE_CONFIRMATION_MISMATCH, nothing written', async () => {
      const { service, prisma } = makeMocks();
      const err = await rejectionOf(
        service.erase('r-1', 'c-1', 'Someone Else', MANAGER),
      );
      expect(err.getStatus()).toBe(422);
      expect(err.getResponse()).toMatchObject({
        code: 'ERASE_CONFIRMATION_MISMATCH',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('already erased → 409 CUSTOMER_ERASED', async () => {
      const { service } = makeMocks({
        customer: { id: 'c-1', name: 'Erased customer', status: 'erased' },
      });
      const err = await rejectionOf(
        service.erase('r-1', 'c-1', 'Erased customer', MANAGER),
      );
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_ERASED' });
    });

    it('merged → 410 CUSTOMER_MERGED with the survivor', async () => {
      const { service } = makeMocks({
        customer: {
          id: 'c-1',
          name: 'A',
          status: 'merged',
          mergedIntoId: 'c-9',
        },
      });
      const err = await rejectionOf(service.erase('r-1', 'c-1', 'A', MANAGER));
      expect(err.getStatus()).toBe(410);
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_MERGED',
        details: { mergedInto: 'c-9' },
      });
    });

    it("another business's customer → 404 (tenant-scoped read)", async () => {
      const { service, prisma } = makeMocks({ customer: null });
      const err = await rejectionOf(service.erase('r-1', 'c-1', 'A', MANAGER));
      expect(err.getStatus()).toBe(404);
      expect(prisma.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'c-1', restaurantId: 'r-1' },
      });
    });
  });

  describe('erase happy path', () => {
    it('withdraws consent, zeroes loyalty, redacts copies, erases PII and unlinks, all in the tx', async () => {
      const { service, tx, consents } = makeMocks();

      const res = await service.erase('r-1', 'c-1', 'asha rao', MANAGER);

      expect(consents.withdrawAllForErase).toHaveBeenCalledWith(
        tx,
        'r-1',
        'c-1',
        MANAGER,
      );

      // Loyalty: a keyed erase row to zero, then the balance.
      expect(tx.loyaltyTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          loyaltyAccountId: 'la-1',
          type: 'erase',
          points: -420,
          balance: 0,
          idempotencyKey: eraseKey('c-1'),
        }),
      });
      expect(eraseKey('c-1')).toBe('erase:c-1');
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith({
        where: { id: 'la-1' },
        data: { points: 0 },
      });
      expect(tx.loyaltyAccount.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { restaurantId: 'r-1', customerId: 'c-1' },
        }),
      );

      // Copies redacted for this customer's orders only.
      // Linked orders, plus walk-in orders carrying the phone index (PR-2).
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
        OR: [
          { restaurantId: 'r-1', customerId: { in: ['c-1'] } },
          {
            restaurantId: 'r-1',
            OR: [{ customerInfo: { path: ['phoneIndex'], equals: 'idx-1' } }],
          },
        ],
      });
      expect(tx.order.updateMany.mock.calls[0][0].data).toEqual({
        customerInfo: { name: 'Erased customer' },
        deliveryAddress: null,
      });
      // Reservations and waitlist entries (no customer id) by the phone
      // blind index, in this business only (compliance PR-2).
      expect(tx.reservation.updateMany).toHaveBeenCalledWith({
        where: { restaurantId: 'r-1', phoneIndex: { in: ['idx-1'] } },
        data: {
          customerName: 'Erased customer',
          customerPhone: null,
          customerEmail: null,
          phoneIndex: null,
        },
      });
      expect(tx.waitlistEntry.updateMany).toHaveBeenCalledWith({
        where: { restaurantId: 'r-1', phoneIndex: { in: ['idx-1'] } },
        data: {
          customerName: 'Erased customer',
          customerPhone: null,
          phoneIndex: null,
        },
      });
      // The index is read before eraseCustomerPii nulls it.
      expect(tx.customer.findMany.mock.invocationCallOrder[0]).toBeLessThan(
        tx.$executeRaw.mock.invocationCallOrder.at(-1)!,
      );

      // The per-row crypto-erase, bounded to this business and customer.
      const [strings, ...values] = tx.$executeRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      const q = Prisma.sql(strings, ...(values as Prisma.Sql[]));
      expect(q.text).toContain(`'REDACTED-' || md5("id")`);
      expect(q.values).toEqual(expect.arrayContaining(['r-1', 'c-1', 'u-m']));

      expect(tx.customer.update).toHaveBeenCalledWith({
        where: { id: 'c-1', restaurantId: 'r-1' },
        data: { endCustomerId: null },
      });
      // The mail provider's message id (a link to its logs) is dropped.
      expect(tx.campaignRecipient.updateMany).toHaveBeenCalledWith({
        where: { restaurantId: 'r-1', customerId: 'c-1' },
        data: { providerMessageId: null },
      });

      expect(res).toMatchObject({
        erased: true,
        customerId: 'c-1',
        consentsWithdrawn: 1,
        pointsZeroed: 420,
        orders: 1,
      });
    });

    it('locks the row before any change', async () => {
      const { service, tx, consents } = makeMocks();
      await service.erase('r-1', 'c-1', 'Asha Rao', MANAGER);
      const [strings] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray];
      expect(strings.join('?')).toMatch(/FROM "customers"[\s\S]*FOR UPDATE/);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        consents.withdrawAllForErase.mock.invocationCallOrder[0],
      );
    });

    it('a zero balance writes no ledger row; no account → nothing to zero', async () => {
      const zero = makeMocks({ points: 0 });
      await zero.service.erase('r-1', 'c-1', 'Asha Rao', MANAGER);
      expect(zero.tx.loyaltyTransaction.create).not.toHaveBeenCalled();

      const none = makeMocks({ account: false });
      const res = await none.service.erase('r-1', 'c-1', 'Asha Rao', MANAGER);
      expect(none.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
      expect(res.pointsZeroed).toBe(0);
    });

    it('the customer.erase audit carries counts, no PII', async () => {
      const { service, tx } = makeMocks();
      await service.erase('r-1', 'c-1', 'Asha Rao', MANAGER, {
        ipAddress: '1.2.3.4',
      });
      const audit = tx.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        restaurantId: 'r-1',
        userId: 'u-m',
        action: 'customer.erase',
        resource: 'customer',
        resourceId: 'c-1',
      });
      expect(JSON.stringify(audit.details)).not.toMatch(
        /Asha|9876|asha@|Pune|ABCDE|Window/i,
      );
      expect(audit.details).toMatchObject({
        consentsWithdrawn: 1,
        pointsZeroed: 420,
      });
    });
  });

  describe('exportData', () => {
    it('includes the decrypted profile, consent, loyalty ledger and order refs', async () => {
      const { service, prisma, consents } = makeMocks();

      const out = await service.exportData('r-1', 'c-1', MANAGER);

      expect(out.business).toBe('Chai Point');
      expect(out.profile).toMatchObject({
        id: 'c-1',
        name: 'Asha  Rao',
        phone: '+919876543210',
        email: 'asha@x.in',
        address: { city: 'Pune' },
        taxId: '27ABCDE1234F1Z5',
        notes: 'Window seat',
      });
      expect(out.consent).toEqual({
        consents: [{ channel: 'email', state: 'granted' }],
        events: [{ id: 'e-1' }],
      });
      expect(consents.list).toHaveBeenCalledWith('r-1', 'c-1');
      expect(out.loyalty).toEqual({
        points: 420,
        lifetimePoints: 900,
        tier: 'Silver',
        ledger: [{ type: 'earn', points: 420, balance: 420, orderId: 'o-1' }],
      });
      expect(out.orders).toEqual([
        expect.objectContaining({
          id: 'o-1',
          orderNumber: 'ORD-1',
          total: 512.5,
        }),
      ]);
      expect(out).toHaveProperty('appointments');
      // No ciphertext envelope leaks into the export.
      expect(JSON.stringify(out)).not.toMatch(
        /[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{22}==:/,
      );
      // Every read is tenant-scoped.
      expect(prisma.order.findMany.mock.calls[0][0].where).toMatchObject({
        restaurantId: 'r-1',
        customerId: 'c-1',
      });
      expect(prisma.loyaltyAccount.findFirst.mock.calls[0][0].where).toEqual({
        restaurantId: 'r-1',
        customerId: 'c-1',
      });
      expect(prisma.appointment.findMany.mock.calls[0][0].where).toEqual({
        restaurantId: 'r-1',
        customerId: 'c-1',
      });
      // Marketing send history (phase C), tenant-scoped, no contact details.
      expect(out.marketingEmails).toEqual([
        {
          campaign: 'Diwali thali',
          status: 'sent',
          sentAt: new Date('2026-10-02T06:00:00Z'),
          excludedReason: null,
          createdAt: new Date('2026-10-02T05:59:00Z'),
        },
      ]);
      expect(prisma.campaignRecipient.findMany.mock.calls[0][0].where).toEqual({
        restaurantId: 'r-1',
        customerId: 'c-1',
      });
    });

    it('writes a customer.data_export audit with no PII', async () => {
      const { service, prisma } = makeMocks();
      await service.exportData('r-1', 'c-1', MANAGER);
      const audit = prisma.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        action: 'customer.data_export',
        resourceId: 'c-1',
        restaurantId: 'r-1',
        userId: 'u-m',
      });
      expect(JSON.stringify(audit)).not.toMatch(/Asha|9876|asha@/i);
    });

    it('an erased customer cannot be exported (409)', async () => {
      const { service } = makeMocks({
        customer: { id: 'c-1', name: 'Erased customer', status: 'erased' },
      });
      const err = await rejectionOf(service.exportData('r-1', 'c-1', MANAGER));
      expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_ERASED' });
    });
  });
});
