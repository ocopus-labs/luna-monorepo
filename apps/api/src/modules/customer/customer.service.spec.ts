import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CONSENT_NOTICE_VERSION, consentNoticeText } from '@ocopus/domain';
import {
  CUSTOMER_EXPORT_MAX_ROWS,
  CustomerService,
  startOfBusinessMonth,
} from './customer.service';
import { noticeHash } from './customer-consent.service';
import { blindIndex, decryptField, encryptField } from 'src/lib/crypto';

/**
 * The per-business customer book (customers-brief §5.1-5.2, §10).
 *
 * What this proves, rather than restates:
 *  - One handset is one customer: every typed form of a phone resolves to the
 *    same blind index (keys on) or the same E.164 plaintext (keys off), so the
 *    till finds the row and create refuses the duplicate (BE-CUS-12).
 *  - STAFF never receive a full phone or email in a list, and can't page more
 *    than 25 rows at a time (D8, BE-CUS-23); managers can.
 *  - Consent at create is recorded only for a manager with an email, with the
 *    hash of the exact notice; a STAFF tick is ignored and audited (BE-CUS-06).
 *  - Audit rows never carry a phone or email value.
 *  - Delete refuses any history (BE-CUS-35); erased and merged rows can't be
 *    edited or read as live.
 *  - Month boundaries are the business's, not the server's (BE-CUS-37).
 *  - Export refuses above the cap rather than truncating, and is audited.
 *
 * Suites run with the PII keys ON and OFF; the env is saved and restored.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const E164 = '+919876543210';
const MANAGER = { userId: 'u-m', role: 'manager' };
const STAFF = { userId: 'u-s', role: 'staff' };
const LIVE = { status: { in: ['active', 'inactive'] } };

function withKeys(on: boolean) {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeAll(() => {
    if (on) {
      process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
      process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
    } else {
      delete process.env.FIELD_ENCRYPTION_KEY;
      delete process.env.BLIND_INDEX_KEY;
    }
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });

const makeMocks = () => {
  const tx = {
    customer: {
      create: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'c-1', ...data }),
      ),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'c-1', ...data }),
      ),
      delete: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'Chai Point',
        timezone: 'Asia/Kolkata',
        enabledFeatures: [],
      }),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    customerConsent: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    },
    loyaltyAccount: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    },
    order: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    appointment: { count: jest.fn().mockResolvedValue(0) },
    campaignRecipient: { count: jest.fn().mockResolvedValue(0) },
    loyaltyReferral: { count: jest.fn().mockResolvedValue(0) },
    loyaltyTransaction: { count: jest.fn().mockResolvedValue(0) },
    customerConsentEvent: { count: jest.fn().mockResolvedValue(0) },
    customerReceipt: { count: jest.fn().mockResolvedValue(0) },
    refund: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const notice = {
    version: CONSENT_NOTICE_VERSION,
    text: consentNoticeText('Chai Point'),
  };
  const consents = {
    notice: jest.fn().mockResolvedValue(notice),
    applyChange: jest.fn().mockResolvedValue(true),
  };
  const service = new CustomerService(prisma as any, consents as any);
  return { service, prisma, tx, consents, notice };
};

/** A stored row as the list select returns it. */
const listRow = (over: Record<string, unknown> = {}) => ({
  id: 'c-1',
  name: 'Asha Rao',
  phone: encryptField(E164),
  email: encryptField('asha@x.in'),
  phoneLast4: '3210',
  tags: [],
  status: 'active',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  erasedAt: null,
  ...over,
});

describe('startOfBusinessMonth', () => {
  it('Asia/Kolkata: 2026-10-01T00:00+05:30 is 2026-09-30T18:30Z for now=2026-10-10', () => {
    expect(
      startOfBusinessMonth(
        new Date('2026-10-10T06:00:00Z'),
        'Asia/Kolkata',
      ).toISOString(),
    ).toBe('2026-09-30T18:30:00.000Z');
  });

  it("uses the business's date, not UTC: 00:30 IST on 1 Oct is already October", () => {
    // 2026-09-30T19:00Z is still September in UTC (and on a UTC server).
    expect(
      startOfBusinessMonth(
        new Date('2026-09-30T19:00:00Z'),
        'Asia/Kolkata',
      ).toISOString(),
    ).toBe('2026-09-30T18:30:00.000Z');
    // 23:00 IST on 30 Sep is still September for the business.
    expect(
      startOfBusinessMonth(
        new Date('2026-09-30T17:30:00Z'),
        'Asia/Kolkata',
      ).toISOString(),
    ).toBe('2026-08-31T18:30:00.000Z');
  });

  it('a negative-offset zone lands after UTC midnight', () => {
    expect(
      startOfBusinessMonth(
        new Date('2026-10-10T12:00:00Z'),
        'America/New_York',
      ).toISOString(),
    ).toBe('2026-10-01T04:00:00.000Z');
  });
});

describe.each([
  ['keys ON', true],
  ['keys OFF', false],
])('CustomerService — %s', (_label, on) => {
  withKeys(on);

  /** The lookup fragment the service must use for one handset in this mode. */
  const phoneKey = () =>
    on ? { phoneIndex: blindIndex(E164) } : { phone: E164 };

  describe('searchWhere', () => {
    it.each(['9876543210', '09876543210', '+91 98765 43210'])(
      '%j → phone, the same key',
      (term) => {
        const { service } = makeMocks();
        expect(service.searchWhere(term)).toEqual({
          where: phoneKey(),
          kind: 'phone',
        });
      },
    );

    it('an email term matches the lowercased email key exactly', () => {
      const { service } = makeMocks();
      expect(service.searchWhere(' Asha@X.in ')).toEqual({
        where: on
          ? { emailIndex: blindIndex('asha@x.in') }
          : { email: 'asha@x.in' },
        kind: 'email',
      });
    });

    it('a partial phone such as 98765 → partial_contact with an impossible where', () => {
      const { service } = makeMocks();
      expect(service.searchWhere('98765')).toEqual({
        where: { id: { in: [] } },
        kind: 'partial_contact',
      });
    });

    it('anything else is a case-insensitive name match', () => {
      const { service } = makeMocks();
      expect(service.searchWhere('asha')).toEqual({
        where: { name: { contains: 'asha', mode: 'insensitive' } },
        kind: 'name',
      });
    });
  });

  describe('create', () => {
    it('12ab → 400 CUSTOMER_PHONE_INVALID, nothing queried or written', async () => {
      const { service, prisma } = makeMocks();
      const err = await rejectionOf(
        service.create('r-1', { name: 'A', phone: '12ab' } as any, MANAGER),
      );
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_PHONE_INVALID',
      });
      expect(prisma.customer.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('dedups any typed form of the phone against live rows of this business', async () => {
      const { service, prisma } = makeMocks();
      await service.create(
        'r-1',
        { name: 'Asha', phone: '09876543210' } as any,
        MANAGER,
      );
      expect(prisma.customer.findFirst).toHaveBeenCalledWith({
        where: { businessId: 'r-1', ...phoneKey(), ...LIVE },
        select: { id: true },
      });
    });

    it('stores the canonical phone (ciphertext when keyed) and returns it decrypted', async () => {
      const { service, tx } = makeMocks();
      const res = await service.create(
        'r-1',
        { name: 'Asha', phone: '+91 98765 43210', email: 'Asha@X.in' } as any,
        MANAGER,
      );
      const data = tx.customer.create.mock.calls[0][0].data;
      expect(data.businessId).toBe('r-1');
      expect(data.createdBy).toBe('u-m');
      expect(data.phoneLast4).toBe('3210');
      if (on) {
        expect(data.phone).not.toContain('9876');
        expect(decryptField(data.phone)).toBe(E164);
        expect(data.phoneIndex).toBe(blindIndex(E164));
        expect(data.emailIndex).toBe(blindIndex('asha@x.in'));
      } else {
        expect(data.phone).toBe(E164);
        expect(data.phoneIndex).toBeNull();
      }
      expect(res.customer.phone).toBe(E164);
      expect(res.customer.email).toBe('asha@x.in');
    });

    it('an existing phone → 409 CUSTOMER_PHONE_EXISTS carrying the customerId', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({ id: 'c-existing' });
      const err = await rejectionOf(
        service.create(
          'r-1',
          { name: 'A', phone: '9876543210' } as any,
          MANAGER,
        ),
      );
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_PHONE_EXISTS',
        details: { customerId: 'c-existing' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("a lost race (P2002) → 409 CUSTOMER_PHONE_EXISTS with the winner's id", async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'c-winner' });
      prisma.$transaction.mockRejectedValueOnce(p2002());
      const err = await rejectionOf(
        service.create(
          'r-1',
          { name: 'A', phone: '9876543210' } as any,
          MANAGER,
        ),
      );
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_PHONE_EXISTS',
        details: { customerId: 'c-winner' },
      });
    });

    it('manager + marketingConsent + email → consent granted in the same tx with the notice hash', async () => {
      const { service, tx, consents, notice } = makeMocks();
      const res = await service.create(
        'r-1',
        {
          name: 'Asha',
          phone: '9876543210',
          email: 'asha@x.in',
          marketingConsent: true,
        } as any,
        MANAGER,
      );
      expect(consents.applyChange).toHaveBeenCalledTimes(1);
      const [txArg, change] = consents.applyChange.mock.calls[0];
      expect(txArg).toBe(tx);
      expect(change).toEqual({
        businessId: 'r-1',
        customerId: 'c-1',
        channel: 'email',
        to: 'granted',
        source: 'staff_in_person',
        noticeVersion: CONSENT_NOTICE_VERSION,
        noticeTextHash: noticeHash(notice.text),
        actorUserId: 'u-m',
        actorRole: 'manager',
      });
      expect(res.consentRecorded).toBe(true);
      expect(tx.auditLog.create.mock.calls[0][0].data.details).toMatchObject({
        consent: 'email_granted',
      });
    });

    it('STAFF + marketingConsent → NOT recorded, and the audit says consentIgnored: role', async () => {
      const { service, tx, consents } = makeMocks();
      const res = await service.create(
        'r-1',
        {
          name: 'Asha',
          phone: '9876543210',
          email: 'asha@x.in',
          marketingConsent: true,
        } as any,
        STAFF,
      );
      expect(consents.applyChange).not.toHaveBeenCalled();
      expect(consents.notice).not.toHaveBeenCalled();
      expect(res.consentRecorded).toBe(false);
      expect(
        tx.auditLog.create.mock.calls[0][0].data.details.consentIgnored,
      ).toBe('role');
    });

    it('manager + marketingConsent without an email → not recorded', async () => {
      const { service, consents } = makeMocks();
      const res = await service.create(
        'r-1',
        { name: 'A', phone: '9876543210', marketingConsent: true } as any,
        MANAGER,
      );
      expect(consents.applyChange).not.toHaveBeenCalled();
      expect(res.consentRecorded).toBe(false);
    });

    it('the audit row names fields, never phone or email values', async () => {
      const { service, tx } = makeMocks();
      await service.create(
        'r-1',
        {
          name: 'Asha',
          phone: '+91 98765 43210',
          email: 'asha@x.in',
          taxId: '27ABCDE1234F1Z5',
        } as any,
        MANAGER,
      );
      const audit = tx.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        businessId: 'r-1',
        action: 'customer.create',
        resourceId: 'c-1',
      });
      expect(audit.details.fields).toEqual(['name', 'phone', 'email', 'taxId']);
      expect(JSON.stringify(audit)).not.toMatch(/9876|43210|asha@|ABCDE/);
    });
  });

  describe('list', () => {
    it('STAFF: phone/email null, masked forms only, no full contact anywhere in the body', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findMany.mockResolvedValue([
        listRow(on ? {} : { phone: E164, email: 'asha@x.in' }),
      ]);
      prisma.customer.count.mockResolvedValue(1);

      const res = await service.list('r-1', {} as any, STAFF);

      expect(res.customers[0]).toMatchObject({
        phone: null,
        email: null,
        phoneMasked: '•••• 3210',
        emailMasked: 'a•••@x.in',
        hasEmail: true,
      });
      expect(res.contactMasked).toBe(true);
      expect(JSON.stringify(res)).not.toMatch(/9876543210|asha@/);
    });

    it('STAFF: limit capped at 25 even when 100 is asked', async () => {
      const { service, prisma } = makeMocks();
      const res = await service.list('r-1', { limit: 100 } as any, STAFF);
      expect(prisma.customer.findMany.mock.calls[0][0].take).toBe(25);
      expect(res.limit).toBe(25);
    });

    it('STAFF: the consent filter is ignored (it would reveal consent-by-contact)', async () => {
      const { service, prisma } = makeMocks();
      await service.list('r-1', { consent: 'subscribed' } as any, STAFF);
      expect(
        JSON.stringify(prisma.customer.findMany.mock.calls[0][0].where),
      ).not.toContain('consents');
    });

    it('manager: full decrypted phone and email, up to 100 rows', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findMany.mockResolvedValue([
        listRow(on ? {} : { phone: E164, email: 'asha@x.in' }),
      ]);
      const res = await service.list('r-1', { limit: 100 } as any, MANAGER);
      expect(res.customers[0]).toMatchObject({
        phone: E164,
        email: 'asha@x.in',
        phoneMasked: '•••• 3210',
      });
      expect(prisma.customer.findMany.mock.calls[0][0].take).toBe(100);
      expect(res.contactMasked).toBe(false);
    });

    it('is tenant-scoped, live statuses by default, and reports the search kind', async () => {
      const { service, prisma } = makeMocks();
      const res = await service.list('r-1', {} as any, MANAGER, '98765');
      expect(prisma.customer.findMany.mock.calls[0][0].where).toEqual({
        AND: [{ businessId: 'r-1' }, LIVE, { id: { in: [] } }],
      });
      expect(prisma.customer.count.mock.calls[0][0].where).toEqual(
        prisma.customer.findMany.mock.calls[0][0].where,
      );
      expect(res.searchKind).toBe('partial_contact');
    });
  });

  describe('findByPhone', () => {
    it.each(['9876543210', '09876543210', '+91 98765 43210'])(
      '%j finds the one live customer',
      async (typed) => {
        const { service, prisma } = makeMocks();
        prisma.customer.findFirst.mockResolvedValue({
          id: 'c-1',
          phone: on ? encryptField(E164) : E164,
          status: 'active',
        });
        const res = await service.findByPhone('r-1', typed);
        expect(prisma.customer.findFirst).toHaveBeenCalledWith({
          where: { businessId: 'r-1', ...phoneKey(), ...LIVE },
        });
        expect(res.customer.phone).toBe(E164);
      },
    );

    it('12ab → 400; not found → 404 CUSTOMER_NOT_FOUND', async () => {
      const { service } = makeMocks();
      expect(
        (await rejectionOf(service.findByPhone('r-1', '12ab'))).getStatus(),
      ).toBe(400);
      const err = await rejectionOf(service.findByPhone('r-1', '9876543210'));
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_NOT_FOUND' });
    });
  });

  describe('update', () => {
    const existing = () => ({
      id: 'c-1',
      businessId: 'r-1',
      status: 'active',
      phone: on ? encryptField('+919812345678') : '+919812345678',
    });

    it('re-encrypts a changed phone and recomputes index + last4 (no plaintext downgrade)', async () => {
      const { service, prisma, tx } = makeMocks();
      prisma.customer.findFirst
        .mockResolvedValueOnce(existing())
        .mockResolvedValueOnce(null);
      await service.update(
        'r-1',
        'c-1',
        { phone: '098765 43210' } as any,
        MANAGER,
      );

      const { where, data } = tx.customer.update.mock.calls[0][0];
      expect(where).toEqual({ id: 'c-1', businessId: 'r-1' });
      expect(on ? decryptField(data.phone) : data.phone).toBe(E164);
      if (on) expect(data.phone).not.toBe(E164);
      expect(data.phoneIndex).toBe(on ? blindIndex(E164) : null);
      expect(data.phoneLast4).toBe('3210');
      // The duplicate check excludes this row.
      expect(prisma.customer.findFirst.mock.calls[1][0].where).toEqual({
        businessId: 'r-1',
        ...phoneKey(),
        ...LIVE,
        id: { not: 'c-1' },
      });
      expect(
        JSON.stringify(tx.auditLog.create.mock.calls[0][0].data),
      ).not.toMatch(/9876/);
    });

    it('a phone another customer holds → 409 CUSTOMER_PHONE_EXISTS', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst
        .mockResolvedValueOnce(existing())
        .mockResolvedValueOnce({ id: 'c-other' });
      const err = await rejectionOf(
        service.update('r-1', 'c-1', { phone: '9876543210' } as any, MANAGER),
      );
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_PHONE_EXISTS',
        details: { customerId: 'c-other' },
      });
    });

    it('an erased customer → 409 CUSTOMER_ERASED', async () => {
      const { service, prisma, tx } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({
        ...existing(),
        status: 'erased',
      });
      const err = await rejectionOf(
        service.update('r-1', 'c-1', { name: 'X' } as any, MANAGER),
      );
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_ERASED' });
      expect(tx.customer.update).not.toHaveBeenCalled();
    });
  });
});

describe('CustomerService — live-row guards, delete, figures, export', () => {
  withKeys(true);

  it('a merged customer → 410 CUSTOMER_MERGED with mergedInto (tenant-scoped read)', async () => {
    const { service, prisma } = makeMocks();
    prisma.customer.findFirst.mockResolvedValue({
      id: 'c-1',
      status: 'merged',
      mergedIntoId: 'c-9',
    });
    const err = await rejectionOf(service.findById('r-1', 'c-1'));
    expect(err.getStatus()).toBe(410);
    expect(err.getResponse()).toMatchObject({
      code: 'CUSTOMER_MERGED',
      details: { mergedInto: 'c-9' },
    });
    expect(prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-1', businessId: 'r-1' },
    });
  });

  it("another business's id → 404, never the row", async () => {
    const { service } = makeMocks();
    const err = await rejectionOf(service.findById('r-1', 'c-of-r-2'));
    expect(err.getStatus()).toBe(404);
  });

  it('profile opening is audited with the id only', async () => {
    const { service, prisma } = makeMocks();
    prisma.customer.findFirst.mockResolvedValue({
      id: 'c-1',
      name: 'Asha',
      status: 'active',
      phone: encryptField(E164),
      email: encryptField('asha@x.in'),
      phoneLast4: '3210',
      tags: [],
    });
    const res = await service.profile('r-1', 'c-1', STAFF);
    expect(res.customer.phone).toBe(E164);
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'customer.view',
      resourceId: 'c-1',
      businessId: 'r-1',
      userId: 'u-s',
    });
    expect(JSON.stringify(audit)).not.toMatch(/9876|asha@/);
  });

  describe('money figures are for revenue roles, never STAFF', () => {
    const AGG = [
      {
        customer_id: 'c-1',
        visits: 4,
        spend_net: '2480.00',
        last_visit_at: new Date('2026-10-01T00:00:00Z'),
        first_visit_at: new Date('2026-08-01T00:00:00Z'),
      },
    ];
    const profileRow = {
      id: 'c-1',
      name: 'Asha',
      status: 'active',
      phone: encryptField(E164),
      email: null,
      phoneLast4: '3210',
      tags: [],
    };

    it('list: STAFF rows carry spendNet null; a manager gets the figure', async () => {
      for (const [viewer, expected] of [
        [STAFF, null],
        [MANAGER, 2480],
      ] as const) {
        const { service, prisma } = makeMocks();
        prisma.customer.findMany.mockResolvedValue([listRow()]);
        prisma.$queryRaw.mockResolvedValue(AGG);
        const res = await service.list('r-1', {} as any, viewer);
        expect(res.customers[0]).toMatchObject({
          visits: 4,
          spendNet: expected,
        });
      }
    });

    it('profile: STAFF see the visit count, not spend or average order', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue(profileRow);
      prisma.$queryRaw.mockResolvedValue(AGG);
      const res = await service.profile('r-1', 'c-1', STAFF);
      expect(res.figures).toMatchObject({
        orders: 4,
        spendNet: null,
        avgOrder: null,
      });
      expect(JSON.stringify(res.figures)).not.toContain('2480');
    });

    it('profile: a manager keeps spend and average order', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue(profileRow);
      prisma.$queryRaw.mockResolvedValue(AGG);
      const res = await service.profile('r-1', 'c-1', MANAGER);
      expect(res.figures).toMatchObject({
        orders: 4,
        spendNet: 2480,
        avgOrder: 620,
      });
    });

    it('findWithOrders (the MCP history): no spend or order pricing without money', async () => {
      const run = async (money: boolean) => {
        const { service, prisma } = makeMocks();
        prisma.customer.findFirst.mockResolvedValue({
          ...profileRow,
          orders: [
            {
              id: 'o-1',
              orderNumber: '101',
              orderType: 'dine_in',
              status: 'completed',
              paymentStatus: 'paid',
              pricing: { total: 640 },
              createdAt: new Date('2026-10-01T00:00:00Z'),
            },
          ],
        });
        prisma.$queryRaw.mockResolvedValue(AGG);
        return service.findWithOrders('r-1', 'c-1', money);
      };
      const staff = await run(false);
      expect(staff.orderStats.totalSpent).toBeNull();
      expect(JSON.stringify(staff)).not.toMatch(/2480|640|pricing/);
      expect(staff.orderStats.totalOrders).toBe(1);
      const manager = await run(true);
      expect(manager.orderStats.totalSpent).toBe(2480);
    });

    it('order history: totals only when money is allowed', async () => {
      const order = {
        id: 'o-1',
        orderNumber: '101',
        dailyNumber: 23,
        invoiceNumber: 'INV2627/000123',
        orderType: 'dine_in',
        status: 'completed',
        paymentStatus: 'paid',
        pricing: { total: 640 },
        createdAt: new Date('2026-10-01T00:00:00Z'),
      };
      const run = async (money: boolean) => {
        const { service, prisma } = makeMocks();
        prisma.customer.findFirst.mockResolvedValue(profileRow);
        prisma.order.findMany.mockResolvedValue([order]);
        prisma.order.count.mockResolvedValue(1);
        return service.listOrders('r-1', 'c-1', 10, money);
      };
      expect((await run(false)).orders[0]).toMatchObject({
        orderNumber: '101',
        dailyNumber: 23,
        invoiceNumber: 'INV2627/000123',
        total: null,
      });
      expect((await run(true)).orders[0].total).toBe(640);
    });
  });

  describe('delete', () => {
    it.each([
      ['orders', 'order'],
      ['appointments', 'appointment'],
      ['recipients', 'campaignRecipient'],
      ['referrals', 'loyaltyReferral'],
      ['ledger', 'loyaltyTransaction'],
      // RX-31: an account with only a receipt (an advance) is history too.
      ['receipts', 'customerReceipt'],
    ] as const)(
      'with %s → 409 CUSTOMER_HAS_ACTIVITY and nothing deleted',
      async (key, model) => {
        const { service, prisma, tx } = makeMocks();
        prisma.customer.findFirst.mockResolvedValue({ id: 'c-1' });
        (prisma as any)[model].count.mockResolvedValue(2);
        const err = await rejectionOf(service.delete('r-1', 'c-1', 'u-m'));
        expect(err.getStatus()).toBe(409);
        expect(err.getResponse()).toMatchObject({
          code: 'CUSTOMER_HAS_ACTIVITY',
          details: { [key]: 2 },
        });
        expect(tx.customer.delete).not.toHaveBeenCalled();
      },
    );

    it('every activity count is scoped to this business', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({ id: 'c-1' });
      await service.delete('r-1', 'c-1', 'u-m');
      expect(prisma.order.count.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        customerId: 'c-1',
      });
      expect(prisma.appointment.count.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        customerId: 'c-1',
      });
      expect(prisma.campaignRecipient.count.mock.calls[0][0].where).toEqual({
        customerId: 'c-1',
        campaign: { businessId: 'r-1' },
      });
      expect(
        prisma.loyaltyReferral.count.mock.calls[0][0].where.businessId,
      ).toBe('r-1');
      expect(prisma.loyaltyTransaction.count.mock.calls[0][0].where).toEqual({
        account: { businessId: 'r-1', customerId: 'c-1' },
      });
    });

    it('no history → deleted with an audit row, in one transaction', async () => {
      const { service, prisma, tx } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({ id: 'c-1' });
      await service.delete('r-1', 'c-1', 'u-m');
      expect(tx.customer.delete).toHaveBeenCalledWith({
        where: { id: 'c-1', businessId: 'r-1' },
      });
      expect(tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
        action: 'customer.delete',
        resourceId: 'c-1',
      });
    });
  });

  describe('getStats / insights use the business timezone', () => {
    beforeEach(() => {
      jest.useFakeTimers({
        now: new Date('2026-10-10T06:00:00Z'),
        doNotFake: ['nextTick', 'setImmediate'],
      });
    });
    afterEach(() => jest.useRealTimers());

    it('getStats counts new customers from 2026-09-30T18:30Z for an IST business', async () => {
      const { service, prisma } = makeMocks();
      await service.getStats('r-1');
      const gte = prisma.customer.count.mock.calls
        .map((c) => c[0].where.createdAt?.gte as Date | undefined)
        .find(Boolean);
      expect(gte?.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    });

    it("getStats follows the business's own timezone", async () => {
      const { service, prisma } = makeMocks();
      prisma.business.findUnique.mockResolvedValue({
        name: 'X',
        timezone: 'America/New_York',
        enabledFeatures: [],
      });
      await service.getStats('r-1');
      const gte = prisma.customer.count.mock.calls
        .map((c) => c[0].where.createdAt?.gte as Date | undefined)
        .find(Boolean);
      expect(gte?.toISOString()).toBe('2026-10-01T04:00:00.000Z');
    });

    it('insights: topCustomers carry id, name and figures but no phone', async () => {
      const { service, prisma } = makeMocks();
      prisma.$queryRaw
        .mockResolvedValueOnce([{ avg_clv: '250.555', max_clv: '900' }])
        .mockResolvedValueOnce([{ with_orders: 4n, repeat: 1n }])
        .mockResolvedValueOnce([
          {
            id: 'c-1',
            name: 'Asha',
            order_count: 3n,
            total: '900.004',
            last_order_date: new Date('2026-10-01'),
          },
        ]);
      const res = await service.getCustomerInsights('r-1');
      expect(res.topCustomers).toEqual([
        {
          id: 'c-1',
          name: 'Asha',
          orderCount: 3,
          totalSpent: 900,
          lastOrderDate: new Date('2026-10-01'),
        },
      ]);
      expect(res.topCustomers[0]).not.toHaveProperty('phone');
      expect(res.avgClv).toBe(250.56);
      expect(res.retentionRate).toBe(25);
      const gte = prisma.customer.count.mock.calls
        .map((c) => c[0].where.createdAt?.gte as Date | undefined)
        .find(Boolean);
      expect(gte?.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    });
  });

  describe('exportCsv', () => {
    it(`above ${CUSTOMER_EXPORT_MAX_ROWS} rows → 413 EXPORT_TOO_LARGE, never a silent cap`, async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.count.mockResolvedValue(CUSTOMER_EXPORT_MAX_ROWS + 1);
      const err = await rejectionOf(
        service.exportCsv('r-1', {} as any, MANAGER),
      );
      expect(err.getStatus()).toBe(413);
      expect(err.getResponse()).toMatchObject({
        code: 'EXPORT_TOO_LARGE',
        details: {
          limit: CUSTOMER_EXPORT_MAX_ROWS,
          rows: CUSTOMER_EXPORT_MAX_ROWS + 1,
        },
      });
      expect(prisma.customer.findMany).not.toHaveBeenCalled();
    });

    it('exactly at the cap is allowed', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.count.mockResolvedValue(CUSTOMER_EXPORT_MAX_ROWS);
      await expect(
        service.exportCsv('r-1', {} as any, MANAGER),
      ).resolves.toEqual([]);
    });

    it('writes a customer.export audit with the row count and no PII; rows carry consent and last-4, no notes', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.count.mockResolvedValue(1);
      prisma.customer.findMany.mockResolvedValue([
        {
          ...listRow(),
          consents: [{ state: 'granted' }],
        },
      ]);
      const rows = await service.exportCsv(
        'r-1',
        { tag: 'vip' } as any,
        MANAGER,
        { ipAddress: '1.2.3.4' },
      );

      expect(rows).toEqual([
        expect.objectContaining({
          phone: E164,
          phoneLast4: '3210',
          email: 'asha@x.in',
          emailMarketing: 'granted',
        }),
      ]);
      expect(rows[0]).not.toHaveProperty('notes');
      expect(prisma.customer.findMany.mock.calls[0][0].where.AND[0]).toEqual({
        businessId: 'r-1',
      });

      const audit = prisma.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        businessId: 'r-1',
        userId: 'u-m',
        action: 'customer.export',
        details: {
          filters: { status: null, tag: 'vip', consent: null },
          rows: 1,
        },
      });
      expect(JSON.stringify(audit)).not.toMatch(/9876|asha@|Asha/);
    });
  });

  describe('lookupByPhone (CQ-22)', () => {
    it('an unknown number is 200 { customer: null }, matched by the same key, nothing audited', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue(null);
      await expect(
        service.lookupByPhone('r-1', '098765 43210', STAFF),
      ).resolves.toEqual({ customer: null });
      const query = prisma.customer.findFirst.mock.calls[0][0];
      expect(query.where).toMatchObject({ businessId: 'r-1', ...LIVE });
      // The exact-match key (blind index or E.164), never a partial match.
      expect(query.where.phoneIndex ?? query.where.phone).toEqual(
        expect.any(String),
      );
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });

    it('a known number answers the narrow shape and audits by id only', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({
        id: 'c-1',
        name: 'Asha',
        status: 'active',
        phoneLast4: '3210',
      });
      const res = await service.lookupByPhone('r-1', '9876543210', STAFF);
      expect(res.customer).toMatchObject({ id: 'c-1', phone: E164 });
      const audit = prisma.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        action: 'customer.lookup',
        resourceId: 'c-1',
      });
      expect(JSON.stringify(audit)).not.toMatch(/9876|Asha/);
    });

    it('a malformed number is still a 400, never a null', async () => {
      const { service } = makeMocks();
      const err = await rejectionOf(
        service.lookupByPhone('r-1', '12ab', STAFF),
      );
      expect(err.getStatus()).toBe(400);
    });
  });
});
