import { Prisma } from '@prisma/client';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';
import { blindIndex } from '../../lib/crypto';

/**
 * GDPR erasure (Article 17) for end-customers. Proves the request/cancel grace
 * flow and that anonymization redacts every PII surface (identity, linked
 * per-business profiles through the shared per-row crypto-erase, walk-in
 * profiles proven to be this person by a VERIFIED phone, the order copies and
 * saved addresses) while deleting auth artifacts, without dropping the account.
 *
 * The profiles must go through `eraseCustomerPii` (one `$executeRaw` with a
 * per-row `md5(id)` placeholder): the old shared `updateMany` collided on the
 * phone unique once two profiles existed (BE-CUS-13).
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';

const makeService = (
  walkIns: Array<{ id: string; businessId: string }> = [],
) => {
  const tx = {
    endCustomer: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    customer: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue(walkIns),
    },
    order: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    delivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    einvoiceDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    ewayBillDocument: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    receiptDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    endCustomerAddress: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    endCustomerSession: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    endCustomerAccount: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    endCustomerVerification: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // Statutory-invoice checks (CGST Rule 46): none in these fixtures.
    $queryRaw: jest.fn().mockResolvedValue([]),
    reservation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    estimate: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    menuItemReview: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    businessReview: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    deliveryFeedback: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    guestPushSubscription: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    waitlistEntry: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    // The ledger (compliance PR-4).
    dataSubjectRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'dsr-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    endCustomer: { update: tx.endCustomer.update },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new EndCustomerAnonymizationService(prisma as any);
  return { service, prisma, tx };
};

/** Every `$executeRaw` the erase made, rebuilt as SQL text + values. */
const allStatements = (fn: jest.Mock) =>
  fn.mock.calls.map((call) => {
    const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
    return Prisma.sql(strings, ...(values as Prisma.Sql[]));
  });
/** Just the PII erases (`eraseCustomerPii`), not the consent/loyalty side. */
const statements = (fn: jest.Mock) =>
  allStatements(fn).filter((q) => q.text.includes('md5("id")'));

describe('EndCustomerAnonymizationService', () => {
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

  it('requestDeletion stamps deletionRequestedAt', async () => {
    const { service, prisma } = makeService();
    await service.requestDeletion('ec-1');
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      data: { deletionRequestedAt: expect.any(Date) },
    });
  });

  it('requestDeletion opens one erasure request in the ledger (compliance PR-4)', async () => {
    const { service, tx } = makeService();
    await service.requestDeletion('ec-1');
    expect(tx.dataSubjectRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subjectKind: 'end_customer',
        subjectId: 'ec-1',
        kind: 'erasure',
        channel: 'self_service',
        status: 'in_progress',
      }),
    });
    // A repeat request while one is open adds no second row.
    tx.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsr-1' });
    tx.dataSubjectRequest.create.mockClear();
    await service.requestDeletion('ec-1');
    expect(tx.dataSubjectRequest.create).not.toHaveBeenCalled();
  });

  it('cancelDeletion withdraws the open erasure request; anonymizing completes it', async () => {
    const { service, tx } = makeService();
    await service.cancelDeletion('ec-1');
    expect(tx.dataSubjectRequest.updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        subjectKind: 'end_customer',
        subjectId: 'ec-1',
        kind: 'erasure',
      },
      data: { status: 'withdrawn', resolution: 'withdrawn' },
    });
    tx.endCustomer.findUnique.mockResolvedValue({
      id: 'ec-1',
      email: 'a@b.test',
      phoneNumber: '+919800000000',
      phoneNumberVerified: false,
    });
    await service.anonymizeEndCustomer('ec-1');
    expect(
      tx.dataSubjectRequest.updateMany.mock.calls.at(-1)![0],
    ).toMatchObject({
      data: { status: 'completed', resolution: 'fulfilled' },
    });
  });

  it('cancelDeletion clears deletionRequestedAt', async () => {
    const { service, prisma } = makeService();
    await service.cancelDeletion('ec-1');
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      data: { deletionRequestedAt: null },
    });
  });

  describe('anonymizeEndCustomer', () => {
    it('is a no-op when the account no longer exists', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue(null);

      await service.anonymizeEndCustomer('ec-gone');

      expect(tx.endCustomer.update).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('redacts identity, erases linked profiles per row and deletes auth artifacts', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'jane@example.com',
        phoneNumber: '+919876543210',
        phoneNumberVerified: false,
      });

      await service.anonymizeEndCustomer('ec-1');

      // Identity redacted, uniqueness preserved via a hash, verified flags off.
      const idData = tx.endCustomer.update.mock.calls[0][0].data;
      expect(idData.name).toBe('Deleted User');
      expect(idData.email).toMatch(/^deleted-.*@redacted\.local$/);
      expect(idData.phoneNumber).toMatch(/^REDACTED-/);
      expect(idData.image).toBeNull();
      expect(idData.emailVerified).toBe(false);
      expect(idData.phoneNumberVerified).toBe(false);
      expect(idData.marketingOptIn).toBe(false);

      // Linked profiles: the shared per-row erase, not a shared-value updateMany.
      expect(tx.customer.updateMany).not.toHaveBeenCalled();
      const sql = statements(tx.$executeRaw);
      expect(sql).toHaveLength(1);
      expect(sql[0].text).toContain(`"phone" = 'REDACTED-' || md5("id")`);
      expect(sql[0].text).toMatch(/WHERE "end_customer_id" = \$\d+/);
      expect(sql[0].values).toContain('ec-1');

      // Order copies of the linked profiles redacted too.
      // …and every order the account placed itself (QA-6 P1-3).
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
        OR: [
          { customer: { endCustomerId: 'ec-1' } },
          { endCustomerId: 'ec-1' },
        ],
      });

      // Saved addresses are the account's own PII.
      expect(tx.endCustomerAddress.deleteMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
      });

      // Auth artifacts removed; account row itself is kept.
      expect(tx.endCustomerSession.deleteMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
      });
      expect(tx.endCustomerAccount.deleteMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
      });

      // Verification tokens purged by the pre-redaction identifiers.
      expect(tx.endCustomerVerification.deleteMany).toHaveBeenCalledWith({
        where: { identifier: { in: ['jane@example.com', '+919876543210'] } },
      });
    });

    it('CX8: visit review words and shown name go; delivery ratings on their orders are deleted', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'jane@example.com',
        phoneNumber: '+919876543210',
        phoneNumberVerified: false,
      });
      tx.customer.findMany.mockResolvedValue([
        { id: 'c-1', businessId: 'r-1' },
      ]);
      tx.order.findMany.mockResolvedValue([{ id: 'o-1' }]);
      await service.anonymizeEndCustomer('ec-1');
      expect(tx.order.findMany).toHaveBeenCalledWith({
        where: {
          OR: [{ customerId: { in: ['c-1'] } }, { endCustomerId: 'ec-1' }],
        },
        select: { id: true },
      });
      expect(tx.businessReview.updateMany).toHaveBeenCalledWith({
        where: {
          OR: [{ endCustomerId: 'ec-1' }, { orderId: { in: ['o-1'] } }],
        },
        data: { text: null, displayName: null },
      });
      expect(tx.menuItemReview.updateMany).toHaveBeenCalledWith({
        where: { orderId: { in: ['o-1'] }, comment: { not: null } },
        data: { comment: null },
      });
      expect(tx.deliveryFeedback.deleteMany).toHaveBeenCalledWith({
        where: { orderId: { in: ['o-1'] } },
      });
      // The pre-CX8 JSON copy, so a backfill can't bring the words back.
      expect(
        tx.order.updateMany.mock.calls.some(
          (c: any) => c[0].data.feedback === Prisma.DbNull,
        ),
      ).toBe(true);
    });

    it('QA-6: a Google account with no profile: the orders it placed lose their side data too', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'jane@example.com',
        phoneNumber: null,
        phoneNumberVerified: false,
      });
      tx.customer.findMany.mockResolvedValue([]);
      tx.order.findMany.mockResolvedValue([{ id: 'o-g' }]);
      await service.anonymizeEndCustomer('ec-1');
      expect(tx.order.findMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
        select: { id: true },
      });
      expect(tx.deliveryFeedback.deleteMany).toHaveBeenCalledWith({
        where: { orderId: { in: ['o-g'] } },
      });
      expect(tx.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [{ endCustomerId: 'ec-1' }, { orderId: { in: ['o-g'] } }],
        },
      });
    });

    it('an unverified phone does not reach walk-in rows (a typed number proves nothing)', async () => {
      const { service, tx } = makeService([
        { id: 'c-walk', businessId: 'r-1' },
      ]);
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: null,
        phoneNumber: '+919876543210',
        phoneNumberVerified: false,
      });

      await service.anonymizeEndCustomer('ec-1');

      // No walk-in search by phone index (the bookings redaction reads only
      // the account's own linked profiles).
      for (const [args] of tx.customer.findMany.mock.calls)
        expect(args.where).toEqual({ endCustomerId: 'ec-1' });
      for (const q of statements(tx.$executeRaw))
        expect(q.values).not.toContain('c-walk');
    });

    it('withdraws granted consent (erasure events) and zeroes loyalty before erasing', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'jane@example.com',
        phoneNumber: '+919876543210',
        phoneNumberVerified: false,
      });
      await service.anonymizeEndCustomer('ec-1');
      const sql = allStatements(tx.$executeRaw).map((q) => q.text);
      const withdraw = sql.findIndex((t) =>
        t.includes('INSERT INTO "customer_consent_events"'),
      );
      const zero = sql.findIndex((t) =>
        t.includes('INSERT INTO "loyalty_transactions"'),
      );
      const erase = sql.findIndex((t) => t.includes('md5("id")'));
      expect(withdraw).toBeGreaterThanOrEqual(0);
      expect(sql[withdraw]).toContain("'erasure'");
      expect(zero).toBeGreaterThan(withdraw);
      expect(sql[zero]).toContain('ON CONFLICT ("idempotency_key") DO NOTHING');
      expect(erase).toBeGreaterThan(zero);
    });

    it('a verified phone also erases unlinked walk-in rows with that phone index, per business', async () => {
      const { service, tx } = makeService([
        { id: 'c-a', businessId: 'r-1' },
        { id: 'c-b', businessId: 'r-2' },
        { id: 'c-c', businessId: 'r-1' },
      ]);
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: null,
        phoneNumber: '+919876543210',
        phoneNumberVerified: true,
      });

      await service.anonymizeEndCustomer('ec-1');

      expect(tx.customer.findMany).toHaveBeenCalledWith({
        where: { phoneIndex: blindIndex('+919876543210'), endCustomerId: null },
        select: { id: true, businessId: true },
      });
      const sql = statements(tx.$executeRaw);
      // Two tenant-bounded walk-in erases plus the linked-profile erase.
      expect(sql).toHaveLength(3);
      const byBusiness = sql
        .filter((q) => /"business_id" = \$\d+ AND "id" IN/.test(q.text))
        .map((q) =>
          q.values.filter((v) => typeof v === 'string' && /^(r|c)-/.test(v)),
        );
      expect(byBusiness).toEqual(
        expect.arrayContaining([
          expect.arrayContaining(['r-1', 'c-a', 'c-c']),
          expect.arrayContaining(['r-2', 'c-b']),
        ]),
      );
      for (const q of sql) expect(q.text).toContain(`'REDACTED-' || md5("id")`);
      // Their order copies too, scoped to each business.
      expect(tx.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { businessId: 'r-1', customerId: { in: ['c-a', 'c-c'] } },
        }),
      );
      expect(tx.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { businessId: 'r-2', customerId: { in: ['c-b'] } },
        }),
      );
    });

    it('skips the verification purge when there are no identifiers', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-2',
        email: null,
        phoneNumber: null,
        phoneNumberVerified: false,
      });

      await service.anonymizeEndCustomer('ec-2');

      expect(tx.endCustomerVerification.deleteMany).not.toHaveBeenCalled();
      expect(tx.endCustomerAddress.deleteMany).toHaveBeenCalled();
    });

    it('keeps a GST-registered buyer GSTIN while its invoices are inside their term (Rule 46(e))', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'a@b.test',
        phoneNumber: '+919800000000',
        phoneNumberVerified: false,
      });
      tx.customer.findMany.mockResolvedValue([
        { id: 'c-1', businessId: 'r-1' },
      ]);
      tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(
          strings.join('?').includes('c."tax_id"')
            ? [{ id: 'c-1', business_id: 'r-1', tax_id: 'v1:k:sealed' }]
            : [],
        ),
      );
      await service.anonymizeEndCustomer('ec-1');
      const sql = allStatements(tx.$executeRaw);
      const erase = sql.findIndex((q) => q.text.includes('md5("id")'));
      const restore = sql.findIndex((q) => q.text.includes('SET "tax_id" ='));
      expect(restore).toBeGreaterThan(erase);
      expect(sql[restore].values).toEqual(['v1:k:sealed', 'c-1', 'r-1']);
    });
  });
});
