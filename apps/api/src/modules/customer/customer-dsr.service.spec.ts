import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerDsrService, eraseKey, sameName } from './customer-dsr.service';
import {
  encryptField,
  encryptJsonField,
  sealContact,
  sealText,
} from 'src/lib/crypto';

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

const sqlOf = (call: unknown[]): string => {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return Prisma.sql(strings, ...(values as Prisma.Sql[])).text;
};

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
    /** Order ids whose invoice legally keeps the recipient (CGST Rule 46). */
    statutory?: string[];
    /** Buyers whose GSTIN is kept. */
    keepTaxIds?: { id: string; business_id: string; tax_id: string }[];
    /** An open ledger request (null: none). */
    openRequest?: Record<string, unknown> | null;
  } = {},
) {
  const sqlText = (args: unknown[]) =>
    (args[0] as TemplateStringsArray).join('?');
  const customer =
    opts.customer === undefined
      ? {
          id: 'c-1',
          businessId: 'r-1',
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
  const ledgerRow = {
    id: 'dsr-1',
    reference: 'DSR-20261018-0001',
  };
  const dataSubjectRequest = {
    create: jest.fn().mockResolvedValue(ledgerRow),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    findFirst: jest
      .fn()
      .mockResolvedValue(
        opts.openRequest === undefined
          ? { id: 'dsr-open', reference: 'DSR-20261001-AAAA', status: 'open' }
          : opts.openRequest,
      ),
  };
  const tx = {
    $queryRaw: jest.fn((...args: unknown[]) => {
      const q = sqlText(args);
      if (q.includes('c."tax_id"'))
        return Promise.resolve(opts.keepTaxIds ?? []);
      if (q.includes('SELECT o."id" FROM "orders"')) {
        return Promise.resolve((opts.statutory ?? []).map((id) => ({ id })));
      }
      return Promise.resolve([]);
    }),
    dataSubjectRequest,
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
    // RX-48: no store credit wallet.
    customerWallet: { findFirst: jest.fn().mockResolvedValue(null) },
    customerOpeningBalance: { findFirst: jest.fn().mockResolvedValue(null) },
    walletEntry: { findMany: jest.fn().mockResolvedValue([]) },
    receivableReminder: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customerStatementLink: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    alterationTicket: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    estimate: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customerReceipt: {
      findMany: jest.fn().mockResolvedValue([]),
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
      findMany: jest.fn().mockResolvedValue([{ id: 'o-1', businessId: 'r-1' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    delivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    einvoiceDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    ewayBillDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    receiptDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    // CX8: the guest's reviews on these orders.
    businessReview: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    menuItemReview: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    deliveryFeedback: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    guestPushSubscription: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customer: {
      update: jest.fn().mockResolvedValue({}),
      // The phone blind index the reservation/waitlist redaction matches on.
      findMany: jest
        .fn()
        .mockResolvedValue([{ businessId: 'r-1', phoneIndex: 'idx-1' }]),
    },
    reservation: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    waitlistEntry: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'a-1' }) },
  };
  const prisma = {
    dataSubjectRequest,
    customer: {
      findFirst: jest.fn().mockResolvedValue(customer),
      // The guest's phone blind index (walk-ins, bookings: compliance PR-4).
      findMany: jest.fn().mockResolvedValue([
        {
          businessId: 'r-1',
          phone: encryptField('+919876543210'),
          phoneIndex: 'idx-1',
        },
      ]),
    },
    reservation: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'res-1',
          customerName: 'Asha Rao',
          customerPhone: sealText('+919876543210'),
          customerEmail: sealText('asha@x.in'),
          partySize: 4,
          reservationDate: '2026-10-20',
          reservationTime: '20:00',
          status: 'confirmed',
          createdAt: new Date('2026-10-10T00:00:00Z'),
        },
      ]),
    },
    waitlistEntry: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'w-1',
          customerName: 'Asha Rao',
          customerPhone: sealText('+919876543210'),
          partySize: 2,
          status: 'seated',
          joinedAt: new Date('2026-10-11T19:00:00Z'),
        },
      ]),
    },
    delivery: {
      findMany: jest.fn().mockResolvedValue([
        {
          orderId: 'o-1',
          status: 'delivered',
          customerName: 'Asha Rao',
          customerPhone: sealText('+919876543210'),
          customerAddress: sealText('12 MG Road'),
        },
      ]),
    },
    einvoiceDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    ewayBillDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    receiptDelivery: {
      findMany: jest.fn().mockResolvedValue([
        {
          orderId: 'o-1',
          channel: 'email',
          recipient: sealText('asha@x.in'),
        },
      ]),
    },
    businessReview: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { orderId: 'o-1', rating: 2, text: 'Cold', visibility: 'private' },
        ]),
    },
    menuItemReview: { findMany: jest.fn().mockResolvedValue([]) },
    deliveryFeedback: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { orderId: 'o-1', thumbs: 'down', reasons: ['late'] },
        ]),
    },
    guestPushSubscription: { findMany: jest.fn().mockResolvedValue([]) },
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
    // RX-31: one payment against the account.
    // RX-48: no store credit wallet.
    customerWallet: { findFirst: jest.fn().mockResolvedValue(null) },
    customerOpeningBalance: { findFirst: jest.fn().mockResolvedValue(null) },
    walletEntry: { findMany: jest.fn().mockResolvedValue([]) },
    receivableReminder: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customerStatementLink: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    alterationTicket: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    estimate: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customerReceipt: {
      findMany: jest.fn().mockResolvedValue([
        {
          number: 2,
          receivedOn: new Date('2026-10-05T00:00:00Z'),
          method: 'upi',
          reference: '123456789012',
          note: null,
          amount: '1200.00',
          allocations: [{ orderId: 'o-1', amount: '1200.00' }],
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
    business: {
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
          customerId: 'c-1',
          customerInfo: sealContact({
            name: 'Asha Rao',
            phone: '+919876543210',
          }),
          createdAt: new Date(),
        },
        {
          id: 'o-2',
          orderNumber: 'ORD-2',
          orderType: 'takeaway',
          status: 'completed',
          paymentStatus: 'paid',
          pricing: { total: 90 },
          customerId: null,
          customerInfo: sealContact({ name: 'Asha', phone: '+919876543210' }),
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
        where: { id: 'c-1', businessId: 'r-1' },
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
      // RX-31: receipts keep amounts and allocations; their free-text note goes.
      expect(tx.customerReceipt.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: 'c-1' },
        data: { note: null },
      });
      // RX-31b: a void's reason is replaced (required while voided).
      expect(tx.customerReceipt.updateMany).toHaveBeenCalledWith({
        where: {
          businessId: 'r-1',
          customerId: 'c-1',
          voidedAt: { not: null },
        },
        data: { voidReason: 'Removed on erasure' },
      });
      // RX-49: measurements and notes on their alteration tickets go, and
      // nothing more is sent to them.
      expect(tx.alterationTicket.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: 'c-1' },
        data: {
          measurements: null,
          notes: null,
          description: null,
          notifyCustomer: false,
        },
      });
      // RX-70: the notes on their estimates and the estimates' links go.
      expect(tx.estimate.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: 'c-1' },
        data: { notes: null, shareTokenHash: null, shareExpiresAt: null },
      });
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith({
        where: { id: 'la-1' },
        data: { points: 0 },
      });
      expect(tx.loyaltyAccount.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { businessId: 'r-1', customerId: 'c-1' },
        }),
      );

      // Copies redacted for this customer's orders only.
      // Linked orders, plus walk-in orders carrying the phone index (PR-2).
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
        OR: [
          { businessId: 'r-1', customerId: { in: ['c-1'] } },
          {
            businessId: 'r-1',
            OR: [{ customerInfo: { path: ['phoneIndex'], equals: 'idx-1' } }],
          },
        ],
      });
      expect(tx.order.updateMany.mock.calls[0][0].data).toEqual({
        customerInfo: { name: 'Erased customer' },
        deliveryAddress: null,
        deliveryNotes: null,
      });
      // Reservations and waitlist entries (no customer id) by the phone
      // blind index, in this business only (compliance PR-2).
      expect(tx.reservation.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', phoneIndex: { in: ['idx-1'] } },
        data: {
          customerName: 'Erased customer',
          customerPhone: null,
          customerEmail: null,
          phoneIndex: null,
          specialRequests: null,
          trackingToken: null,
          deviceHash: null,
          endCustomerId: null,
        },
      });
      expect(tx.waitlistEntry.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', phoneIndex: { in: ['idx-1'] } },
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
        where: { id: 'c-1', businessId: 'r-1' },
        data: { endCustomerId: null },
      });
      // The mail provider's message id (a link to its logs) is dropped.
      expect(tx.campaignRecipient.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: 'c-1' },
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
        businessId: 'r-1',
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
      expect(out.orders[0]).toEqual(
        expect.objectContaining({
          id: 'o-1',
          orderNumber: 'ORD-1',
          total: 512.5,
        }),
      );
      expect(out).toHaveProperty('appointments');
      // RX-31: payments against their account, ids and amounts only.
      expect(out.accountReceipts).toEqual([
        {
          number: 2,
          receivedOn: new Date('2026-10-05T00:00:00Z'),
          method: 'upi',
          reference: '123456789012',
          note: null,
          amount: 1200,
          allocations: [{ orderId: 'o-1', amount: 1200 }],
          voided: null,
        },
      ]);
      // No ciphertext envelope leaks into the export.
      expect(JSON.stringify(out)).not.toMatch(
        /[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{22}==:/,
      );
      // Every read is tenant-scoped: linked orders, plus walk-in orders
      // carrying the guest's phone index (compliance PR-4).
      expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        deletedAt: null,
        OR: [
          { customerId: 'c-1' },
          {
            businessId: 'r-1',
            OR: expect.arrayContaining([
              { customerInfo: { path: ['phoneIndex'], equals: 'idx-1' } },
            ]),
          },
        ],
      });
      expect(prisma.loyaltyAccount.findFirst.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        customerId: 'c-1',
      });
      expect(prisma.appointment.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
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
        businessId: 'r-1',
        customerId: 'c-1',
      });
    });

    it('CX8: exports the reviews and private delivery ratings of their orders, scoped', async () => {
      const { service, prisma } = makeMocks();
      const out = await service.exportData('r-1', 'c-1', MANAGER);
      expect(out.visitReviews).toEqual([
        { orderId: 'o-1', rating: 2, text: 'Cold', visibility: 'private' },
      ]);
      expect(out.deliveryRatings).toEqual([
        { orderId: 'o-1', thumbs: 'down', reasons: ['late'] },
      ]);
      for (const m of [
        prisma.menuItemReview.findMany,
        prisma.deliveryFeedback.findMany,
      ]) {
        expect(m.mock.calls[0][0].where).toEqual({
          businessId: 'r-1',
          orderId: { in: ['o-1', 'o-2'] },
        });
      }
      // CX11: visit reviews also come from the guest's online bookings here.
      const reviewWhere = prisma.businessReview.findMany.mock.calls[0][0].where;
      expect(reviewWhere.businessId).toBe('r-1');
      expect(reviewWhere.OR[0]).toEqual({ orderId: { in: ['o-1', 'o-2'] } });
      expect(reviewWhere.OR[1].reservation.is.businessId).toBe('r-1');
    });

    it('writes a customer.data_export audit with no PII', async () => {
      const { service, tx } = makeMocks();
      await service.exportData('r-1', 'c-1', MANAGER);
      const audit = tx.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        action: 'customer.data_export',
        resourceId: 'c-1',
        businessId: 'r-1',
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

  describe('guest DSR v2 (compliance PR-4)', () => {
    it('exports reservations, waitlist, walk-in orders, deliveries and receipts found by the phone index, opened', async () => {
      const { service, prisma } = makeMocks();
      const out = await service.exportData('r-1', 'c-1', MANAGER);

      expect(prisma.reservation.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        phoneIndex: { in: expect.arrayContaining(['idx-1']) },
      });
      expect(prisma.waitlistEntry.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        phoneIndex: { in: expect.arrayContaining(['idx-1']) },
      });
      expect(prisma.delivery.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        orderId: { in: ['o-1', 'o-2'] },
      });
      expect(out.reservations).toEqual([
        expect.objectContaining({
          id: 'res-1',
          customerPhone: '+919876543210',
          customerEmail: 'asha@x.in',
        }),
      ]);
      expect(out.waitlist).toEqual([
        expect.objectContaining({ id: 'w-1', customerPhone: '+919876543210' }),
      ]);
      expect(out.deliveries).toEqual([
        expect.objectContaining({
          customerPhone: '+919876543210',
          customerAddress: '12 MG Road',
        }),
      ]);
      expect(out.receipts).toEqual([
        expect.objectContaining({ recipient: 'asha@x.in' }),
      ]);
      // The walk-in order is included and marked as not linked; its sealed
      // contact copy is opened, without the blind index.
      expect(out.orders.map((o) => [o.id, o.linked])).toEqual([
        ['o-1', true],
        ['o-2', false],
      ]);
      expect(out.orders[1].contact).toMatchObject({ phone: '+919876543210' });
      expect(out.orders[1].contact).not.toHaveProperty('phoneIndex');
      // No ciphertext envelope reaches the export.
      expect(JSON.stringify(out)).not.toMatch(/"v1:[^"]+:[^"]+:[^"]+:/);
    });

    it('records the export in the ledger as answered on the spot, citing the audit row', async () => {
      const { service, tx } = makeMocks();
      const out = await service.exportData('r-1', 'c-1', MANAGER);
      expect(tx.dataSubjectRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subjectKind: 'guest',
          subjectId: 'c-1',
          businessId: 'r-1',
          kind: 'access',
          channel: 'admin',
          status: 'completed',
          resolution: 'fulfilled',
          handledBy: 'u-m',
          auditRef: 'audit_logs:a-1',
        }),
      });
      expect(out.requestReference).toBe('DSR-20261018-0001');
      // The ledger row holds no PII.
      const row = tx.dataSubjectRequest.create.mock.calls[0][0].data;
      expect(JSON.stringify(row)).not.toMatch(/Asha|9876|asha@/i);
    });

    it('closes the open request it answers, scoped to the business', async () => {
      const { service, prisma, tx } = makeMocks();
      await service.exportData('r-1', 'c-1', MANAGER, {
        requestId: 'dsr-open',
      });
      expect(
        prisma.dataSubjectRequest.findFirst.mock.calls[0][0].where,
      ).toEqual({
        id: 'dsr-open',
        businessId: 'r-1',
        status: { in: ['open', 'in_progress'] },
      });
      expect(tx.dataSubjectRequest.create).not.toHaveBeenCalled();
      const close = tx.dataSubjectRequest.updateMany.mock.calls.at(-1)![0];
      expect(close.where).toMatchObject({
        id: 'dsr-open',
        businessId: 'r-1',
      });
      expect(close.data).toMatchObject({
        status: 'completed',
        resolution: 'fulfilled',
        handledBy: 'u-m',
        auditRef: 'audit_logs:a-1',
      });
    });

    it("refuses another business's (or a closed) request id with 404 before reading anything", async () => {
      const { service, prisma } = makeMocks({ openRequest: null });
      const err = await rejectionOf(
        service.exportData('r-1', 'c-1', MANAGER, { requestId: 'dsr-x' }),
      );
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({
        code: 'PRIVACY_REQUEST_NOT_FOUND',
      });
      expect(prisma.order.findMany).not.toHaveBeenCalled();
      const erase = makeMocks({ openRequest: null });
      const e2 = await rejectionOf(
        erase.service.erase('r-1', 'c-1', 'Asha Rao', MANAGER, {
          requestId: 'dsr-x',
        }),
      );
      expect(e2.getStatus()).toBe(404);
      expect(erase.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('erase keeps the recipient on a CGST Rule 46 invoice and the buyer GSTIN, then reports a partial erase', async () => {
      const keep = [
        { id: 'c-1', business_id: 'r-1', tax_id: 'v1:k:sealed-gstin' },
      ];
      const { service, tx } = makeMocks({
        statutory: ['o-1'],
        keepTaxIds: keep,
      });

      const res = await service.erase(
        'r-1',
        'c-1',
        'Asha Rao',
        MANAGER,
        {},
        new Date('2026-10-18T00:00:00Z'),
      );

      // The statutory check is the shared Rule 46 SQL, inside the 8-year term.
      const statutory = tx.$queryRaw.mock.calls.find((c) =>
        sqlOf(c).includes('SELECT o."id" FROM "orders"'),
      )!;
      expect(sqlOf(statutory)).toContain('"invoice_number" IS NOT NULL');
      expect(sqlOf(statutory)).toContain(`"status" <> 'cancelled'`);
      // That order keeps name and address: only the contact keys go.
      const keptUpdate = tx.$executeRaw.mock.calls.find((c) =>
        sqlOf(c).includes('UPDATE "orders" SET'),
      )!;
      expect(sqlOf(keptUpdate)).toContain('"customer_info" - ');
      // …and is not in the full redaction.
      expect(
        tx.order.updateMany.mock.calls.some((c) => 'customerInfo' in c[0].data),
      ).toBe(false);
      // The GSTIN goes back after the crypto-erase nulled it.
      const restore = tx.$executeRaw.mock.calls.findIndex((c) =>
        sqlOf(c).includes('SET "tax_id" ='),
      );
      const erase = tx.$executeRaw.mock.calls.findIndex((c) =>
        sqlOf(c).includes(`'REDACTED-' || md5("id")`),
      );
      expect(restore).toBeGreaterThan(erase);
      expect(res).toMatchObject({ statutoryInvoicesKept: 1, gstinsKept: 1 });
      expect(tx.dataSubjectRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: 'erasure',
          resolution: 'partially_fulfilled',
          auditRef: 'audit_logs:a-1',
        }),
      });
    });

    it('erase without a statutory invoice is a full erase, and clears the guest feedback', async () => {
      const { service, tx } = makeMocks();
      const res = await service.erase('r-1', 'c-1', 'Asha Rao', MANAGER);
      expect(res).toMatchObject({ statutoryInvoicesKept: 0, gstinsKept: 0 });
      // Linked orders and walk-in orders carrying the phone index.
      const feedback = tx.order.updateMany.mock.calls.find(
        (c) => c[0].data.feedback === Prisma.DbNull,
      )![0];
      expect(feedback.where).toMatchObject({
        businessId: 'r-1',
        OR: [
          { customerId: 'c-1' },
          expect.objectContaining({ businessId: 'r-1' }),
        ],
      });
      expect(tx.dataSubjectRequest.create.mock.calls[0][0].data).toMatchObject({
        kind: 'erasure',
        resolution: 'fulfilled',
      });
    });

    it('CX8: erase removes the guest’s review words and name, dish comments and delivery ratings on their orders', async () => {
      const { service, tx } = makeMocks();
      await service.erase('r-1', 'c-1', 'Asha Rao', MANAGER);
      const scope = { businessId: 'r-1', orderId: { in: ['o-1'] } };
      expect(tx.businessReview.updateMany).toHaveBeenCalledWith({
        where: scope,
        data: { text: null, displayName: null, endCustomerId: null },
      });
      expect(tx.menuItemReview.updateMany).toHaveBeenCalledWith({
        where: { ...scope, comment: { not: null } },
        data: { comment: null },
      });
      expect(tx.deliveryFeedback.deleteMany).toHaveBeenCalledWith({
        where: scope,
      });
    });

    it('a request closed by someone else meanwhile undoes the export (404, transaction rolled back)', async () => {
      const { service, tx } = makeMocks();
      tx.dataSubjectRequest.updateMany.mockResolvedValue({ count: 0 });
      const err = await rejectionOf(
        service.exportData('r-1', 'c-1', MANAGER, { requestId: 'dsr-open' }),
      );
      expect(err.getStatus()).toBe(404);
      // Rebinding the subject only ever touches an open request.
      expect(
        tx.dataSubjectRequest.updateMany.mock.calls[0][0].where,
      ).toMatchObject({
        id: 'dsr-open',
        businessId: 'r-1',
        status: { in: ['open', 'in_progress'] },
      });
    });
  });
});
