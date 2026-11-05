import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerMergeService, mergeKeys } from './customer-merge.service';
import { blindIndex, decryptField, encryptField } from 'src/lib/crypto';

/**
 * Customer merge (customers-brief §5.2, BE-CUS-17, D16). Loyalty is a money
 * path: points must add exactly (1,250 + 300 → 1,550), every movement must be
 * a keyed ledger row so a retry can't double-credit, and the duplicate's
 * expiry dates must survive. The duplicate's PII is crypto-erased BEFORE the
 * survivor takes its phone, or the survivor's update would collide on the
 * index. A replay with the same key returns the first result.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const MANAGER = { userId: 'u-m', role: 'manager' };
const S = 'aaaaaaaa-0000-4000-8000-000000000001';
const D = 'bbbbbbbb-0000-4000-8000-000000000002';

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

const d = (iso: string) => new Date(iso);

function customerRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    businessId: 'r-1',
    name: id === S ? 'Asha Rao' : 'asha rao',
    phone: encryptField(id === S ? '+919876543210' : '+919812345678'),
    email: id === S ? null : encryptField('asha@x.in'),
    address: null,
    taxId: null,
    tags: id === S ? ['vip'] : ['lunch', 'vip'],
    notes: id === S ? 'Likes window seat' : 'Allergic to nuts',
    status: 'active',
    endCustomerId: null,
    phoneLast4: id === S ? '3210' : '5678',
    ...over,
  };
}

interface World {
  customers?: Array<ReturnType<typeof customerRow>>;
  prior?: Record<string, unknown> | null;
  referral?: { id: string } | null;
  openOrders?: number;
  survivorReferred?: number;
  accounts?: Array<Record<string, unknown>>;
  credits?: Array<Record<string, unknown>>;
  receipts?: Array<{ id: string }>;
  movedOrders?: Array<{ id: string }>;
}

function makeMocks(w: World = {}) {
  const customers = w.customers ?? [customerRow(S), customerRow(D)];
  const accounts = w.accounts ?? [
    {
      id: 'la-s',
      customerId: S,
      points: 1250,
      lifetimePoints: 2000,
      tier: 'silver',
      tierId: 't-silver',
      loyaltyTier: { minPoints: 1000 },
    },
    {
      id: 'la-d',
      customerId: D,
      points: 300,
      lifetimePoints: 450,
      tier: 'bronze',
      tierId: 't-bronze',
      loyaltyTier: { minPoints: 0 },
    },
  ];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    customerMerge: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: any) => Promise.resolve({ ...data })),
    },
    customer: {
      findMany: jest.fn().mockResolvedValue(customers),
      update: jest.fn().mockResolvedValue({}),
    },
    couponRedemption: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    loyaltyReferral: {
      findFirst: jest.fn().mockResolvedValue(w.referral ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(w.survivorReferred ?? 0),
    },
    order: {
      count: jest.fn().mockResolvedValue(w.openOrders ?? 0),
      findMany: jest
        .fn()
        .mockResolvedValue(w.movedOrders ?? [{ id: 'o-2' }, { id: 'o-1' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 4 }),
    },
    appointment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    receivableReminder: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    customerStatementLink: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    alterationTicket: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    estimate: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // RX-48: the duplicate has no store credit wallet.
    customerWallet: { findFirst: jest.fn().mockResolvedValue(null) },
    // RX-31: receipts follow the bills to the survivor.
    customerReceipt: {
      findMany: jest.fn().mockResolvedValue(w.receipts ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // RX-45: no opening balances unless a test sets one.
    customerOpeningBalance: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    ledgerOpening: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    customerReceiptAllocation: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    campaignRecipient: {
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
    loyaltyAccount: {
      findMany: jest.fn().mockResolvedValue(accounts),
      findUniqueOrThrow: jest.fn(({ where }: any) =>
        Promise.resolve(accounts.find((a) => a.id === where.id)),
      ),
      update: jest.fn().mockResolvedValue({}),
    },
    loyaltyTransaction: {
      updateMany: jest.fn().mockResolvedValue({ count: 3 }),
      findMany: jest.fn().mockResolvedValue(
        w.credits ?? [
          {
            id: 'lt-1',
            points: 200,
            expiresAt: d('2027-01-01T00:00:00Z'),
            createdAt: d('2026-01-01T00:00:00Z'),
          },
          {
            id: 'lt-2',
            points: 100,
            expiresAt: d('2027-06-01T00:00:00Z'),
            createdAt: d('2026-06-01T00:00:00Z'),
          },
        ],
      ),
      create: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    customerMerge: { findUnique: jest.fn().mockResolvedValue(w.prior ?? null) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const consents = {
    mergeInto: jest
      .fn()
      .mockResolvedValue([{ channel: 'email', state: 'unsubscribed' }]),
  };
  const service = new CustomerMergeService(prisma as any, consents as any);
  return { service, prisma, tx, consents };
}

const dto = (over: Record<string, unknown> = {}) =>
  ({
    survivorId: S,
    duplicateId: D,
    idempotencyKey: 'merge-key-1',
    ...over,
  }) as any;

describe('CustomerMergeService.merge', () => {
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

  describe('idempotency', () => {
    it('a replay with the same key returns the prior result with replayed:true and writes nothing', async () => {
      const prior = {
        id: 'm-1',
        survivorId: S,
        mergedId: D,
        moved: { orders: 4 },
      };
      const { service, prisma, tx } = makeMocks({ prior });

      const res = await service.merge('r-1', dto(), MANAGER);

      expect(res).toEqual({
        mergeId: 'm-1',
        survivorId: S,
        mergedId: D,
        moved: { orders: 4 },
        replayed: true,
      });
      expect(prisma.customerMerge.findUnique).toHaveBeenCalledWith({
        where: {
          businessId_idempotencyKey: {
            businessId: 'r-1',
            idempotencyKey: 'merge-key-1',
          },
        },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.customer.update).not.toHaveBeenCalled();
    });

    it('the same key for a different pair → 409 IDEMPOTENCY_KEY_REUSED', async () => {
      const { service, prisma } = makeMocks({
        prior: { id: 'm-1', survivorId: S, mergedId: 'other', moved: {} },
      });
      const err = await rejectionOf(service.merge('r-1', dto(), MANAGER));
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a concurrent same-key merge that wins the insert (P2002) → its result', async () => {
      const { service, prisma } = makeMocks();
      prisma.$transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      prisma.customerMerge.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'm-2',
          survivorId: S,
          mergedId: D,
          moved: {},
        });
      const res = await service.merge('r-1', dto(), MANAGER);
      expect(res).toMatchObject({ mergeId: 'm-2', replayed: true });
    });
  });

  describe('refusals', () => {
    it('the same id on both sides → CUSTOMER_MERGE_INVALID', async () => {
      const { service, prisma } = makeMocks();
      const err = await rejectionOf(
        service.merge('r-1', dto({ duplicateId: S }), MANAGER),
      );
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_MERGE_INVALID',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each(['erased', 'merged'])(
      'a %s side → CUSTOMER_MERGE_INVALID, nothing written',
      async (status) => {
        const { service, tx } = makeMocks({
          customers: [customerRow(S), customerRow(D, { status })],
        });
        const err = await rejectionOf(service.merge('r-1', dto(), MANAGER));
        expect(err.getResponse()).toMatchObject({
          code: 'CUSTOMER_MERGE_INVALID',
        });
        expect(tx.customer.update).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
      },
    );

    it('a customer of another business is not found (the read is tenant-scoped)', async () => {
      const { service, tx } = makeMocks({ customers: [customerRow(S)] });
      const err = await rejectionOf(service.merge('r-1', dto(), MANAGER));
      expect(err.getStatus()).toBe(404);
      expect(tx.customer.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        id: { in: [S, D] },
      });
    });

    it('a referral between the two → CUSTOMER_MERGE_REFERRAL_CONFLICT', async () => {
      const { service, tx } = makeMocks({ referral: { id: 'ref-1' } });
      const err = await rejectionOf(service.merge('r-1', dto(), MANAGER));
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_MERGE_REFERRAL_CONFLICT',
      });
      expect(tx.loyaltyReferral.findFirst.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        OR: [
          { referrerId: S, referredCustomerId: D },
          { referrerId: D, referredCustomerId: S },
        ],
      });
      expect(tx.customer.update).not.toHaveBeenCalled();
    });

    it('an open order on the duplicate → CUSTOMER_HAS_OPEN_ORDERS', async () => {
      const { service, tx } = makeMocks({ openOrders: 1 });
      const err = await rejectionOf(service.merge('r-1', dto(), MANAGER));
      expect(err.getResponse()).toMatchObject({
        code: 'CUSTOMER_HAS_OPEN_ORDERS',
        details: { openOrders: 1 },
      });
      expect(tx.order.count.mock.calls[0][0].where).toMatchObject({
        businessId: 'r-1',
        customerId: D,
      });
      expect(tx.customer.update).not.toHaveBeenCalled();
    });
  });

  describe('happy path', () => {
    it('locks both rows FOR UPDATE in id order before reading them', async () => {
      const { service, tx } = makeMocks();
      await service.merge('r-1', dto(), MANAGER);
      const [strings, ...values] = tx.$queryRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      const q = Prisma.sql(strings, ...(values as Prisma.Sql[]));
      expect(q.text).toMatch(
        /FROM "customers"[\s\S]*"business_id" = \$1[\s\S]*ORDER BY "id" FOR UPDATE/,
      );
      expect(q.values).toEqual(['r-1', S, D]);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.customer.findMany.mock.invocationCallOrder[0],
      );
    });

    it('marks the duplicate merged and erases its PII BEFORE the survivor takes its phone', async () => {
      const { service, tx } = makeMocks();
      await service.merge(
        'r-1',
        dto({ fieldChoices: { phone: 'duplicate' } }),
        MANAGER,
      );

      const [dupUpdate, survivorUpdate] = tx.customer.update.mock.calls.map(
        (c) => c[0],
      );
      expect(dupUpdate).toEqual({
        where: { id: D, businessId: 'r-1' },
        data: { status: 'merged', mergedIntoId: S, endCustomerId: null },
      });
      const order = (fn: jest.Mock, i = 0) => fn.mock.invocationCallOrder[i];
      expect(order(tx.customer.update, 0)).toBeLessThan(order(tx.$executeRaw));
      expect(order(tx.$executeRaw)).toBeLessThan(order(tx.customer.update, 1));
      // The erase is the per-row md5 statement for the duplicate only.
      const [strings, ...values] = tx.$executeRaw.mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      const q = Prisma.sql(strings, ...(values as Prisma.Sql[]));
      expect(q.text).toContain(`'REDACTED-' || md5("id")`);
      expect(q.values).toEqual(expect.arrayContaining(['r-1', D]));
      expect(q.values).not.toContain(S);

      // Survivor: the duplicate's phone, re-encrypted and re-indexed.
      expect(survivorUpdate.where).toEqual({ id: S, businessId: 'r-1' });
      expect(decryptField(survivorUpdate.data.phone)).toBe('+919812345678');
      expect(survivorUpdate.data.phoneIndex).toBe(blindIndex('+919812345678'));
      expect(survivorUpdate.data.phoneLast4).toBe('5678');
      // Empty survivor email → the duplicate's by default.
      expect(decryptField(survivorUpdate.data.email)).toBe('asha@x.in');
      expect(survivorUpdate.data.name).toBe('Asha Rao');
      expect(survivorUpdate.data.tags).toEqual(['vip', 'lunch']);
      expect(survivorUpdate.data.notes).toBe(
        'Likes window seat\n\nAllergic to nuts',
      );
    });

    it('moves orders, appointments, recipients and referrals, each scoped to the business', async () => {
      const { service, tx } = makeMocks();
      const res = await service.merge('r-1', dto(), MANAGER);

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: D },
        data: { customerId: S },
      });
      expect(tx.appointment.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: D },
        data: { customerId: S },
      });
      expect(tx.campaignRecipient.updateMany).toHaveBeenCalledWith({
        where: { customerId: D, campaign: { businessId: 'r-1' } },
        data: { customerId: S },
      });
      for (const [arg] of tx.loyaltyReferral.updateMany.mock.calls) {
        expect(arg.where.businessId).toBe('r-1');
      }
      expect(res.moved).toMatchObject({
        orders: 4,
        appointments: 1,
        recipients: 2,
        referrals: 2,
      });
      expect(res.replayed).toBe(false);
    });

    it('RX-31: receipts and their allocations follow the bills; the receipts re-post (accounting touch)', async () => {
      const { service, tx } = makeMocks({
        receipts: [{ id: 'cr-2' }, { id: 'cr-1' }],
      });
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.customerReceipt.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: D },
        data: { customerId: S },
      });
      expect(tx.customerReceiptAllocation.updateMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: D },
        data: { customerId: S },
      });
      const touch = tx.$executeRaw.mock.calls
        .map(([q]: any) => q)
        .find(
          (q: any) =>
            q?.sql?.includes('accounting_outbox') &&
            q.values.includes('customer_receipt'),
        );
      expect(touch.values).toEqual(
        expect.arrayContaining(['r-1', 'customer_receipt', ['cr-1', 'cr-2']]),
      );
    });

    it('RX-45: the duplicate’s opening moves to a survivor without one; the opening re-posts on the survivor', async () => {
      const { service, tx } = makeMocks();
      tx.customerOpeningBalance.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.businessId_customerId.customerId === D
            ? { id: 'ob-d', amount: new Prisma.Decimal(500), paid: new Prisma.Decimal(100) }
            : null,
        ),
      );
      tx.ledgerOpening.findUnique.mockResolvedValue({
        id: 'op-1',
        debtors: [
          { customerId: D, amount: '500.00' },
          { customerId: 'c-x', amount: '50.00' },
        ],
      });
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.customerOpeningBalance.update).toHaveBeenCalledWith({
        where: { id: 'ob-d' },
        data: { customerId: S },
      });
      expect(tx.customerOpeningBalance.delete).not.toHaveBeenCalled();
      expect(tx.ledgerOpening.update).toHaveBeenCalledWith({
        where: { id: 'op-1' },
        data: {
          debtors: [
            { customerId: S, amount: '500.00' },
            { customerId: 'c-x', amount: '50.00' },
          ],
        },
      });
      const sqls = tx.$executeRaw.mock.calls.map(([q]: any) =>
        Array.isArray(q) ? q.join('?') : (q?.sql ?? ''),
      );
      expect(sqls.some((q: string) => q.includes('pg_advisory_xact_lock'))).toBe(true);
      const touch = tx.$executeRaw.mock.calls
        .map(([q]: any) => q)
        .find((q: any) => q?.sql?.includes('accounting_outbox') && q.values.includes('opening_balance'));
      expect(touch.values).toEqual(expect.arrayContaining(['r-1', 'opening_balance', ['op-1']]));
    });

    it('RX-45: a survivor with its own opening takes the duplicate’s amount and paid; the duplicate row goes; debtors summed', async () => {
      const { service, tx } = makeMocks();
      tx.customerOpeningBalance.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.businessId_customerId.customerId === D
            ? { id: 'ob-d', amount: new Prisma.Decimal(500), paid: new Prisma.Decimal(100) }
            : { id: 'ob-s' },
        ),
      );
      tx.ledgerOpening.findUnique.mockResolvedValue({
        id: 'op-1',
        debtors: [
          { customerId: S, amount: '200.00' },
          { customerId: D, amount: '500.00' },
        ],
      });
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.customerOpeningBalance.update).toHaveBeenCalledWith({
        where: { id: 'ob-s' },
        data: {
          amount: { increment: new Prisma.Decimal(500) },
          paid: { increment: new Prisma.Decimal(100) },
        },
      });
      expect(tx.customerOpeningBalance.delete).toHaveBeenCalledWith({ where: { id: 'ob-d' } });
      expect(tx.ledgerOpening.update.mock.calls[0][0].data.debtors).toEqual([
        { customerId: S, amount: '700.00' },
      ]);
    });

    it('RX-31: the moved orders re-post to the survivor’s Debtors party (sales_invoice touch)', async () => {
      const { service, tx } = makeMocks();
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.order.findMany).toHaveBeenCalledWith({
        where: { businessId: 'r-1', customerId: D },
        select: { id: true },
      });
      const touch = tx.$executeRaw.mock.calls
        .map(([q]: any) => q)
        .find(
          (q: any) =>
            q?.sql?.includes('accounting_outbox') &&
            q.values.includes('sales_invoice'),
        );
      expect(touch.values).toEqual(
        expect.arrayContaining(['r-1', 'sales_invoice', ['o-1', 'o-2']]),
      );
    });

    it('RX-31: no receipts, nothing moves or re-posts', async () => {
      const { service, tx } = makeMocks();
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.customerReceipt.updateMany).not.toHaveBeenCalled();
    });

    it('loyalty: 1,250 + 300 → the duplicate ledger moves to the survivor account, with keyed markers', async () => {
      const { service, tx } = makeMocks();
      const res = await service.merge('r-1', dto(), MANAGER);
      const mergeId = res.mergeId;

      // Every duplicate row (earns with their expiry and order ids, reversals)
      // moves as-is, so a later refund reverses against the survivor.
      expect(tx.loyaltyTransaction.updateMany).toHaveBeenCalledWith({
        where: { loyaltyAccountId: 'la-d' },
        data: { loyaltyAccountId: 'la-s' },
      });
      const rows = tx.loyaltyTransaction.create.mock.calls.map(
        (c) => c[0].data,
      );
      expect(rows).toEqual([
        expect.objectContaining({
          loyaltyAccountId: 'la-d',
          type: 'merge_out',
          points: 0,
          idempotencyKey: mergeKeys.out(mergeId),
        }),
        expect.objectContaining({
          loyaltyAccountId: 'la-s',
          type: 'merge_in',
          points: 0,
          balance: 1550,
          idempotencyKey: mergeKeys.in(mergeId, 0),
        }),
      ]);
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith({
        where: { id: 'la-s' },
        data: {
          points: { increment: 300 },
          lifetimePoints: { increment: 450 },
          tierId: 't-silver',
        },
      });
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith({
        where: { id: 'la-d' },
        data: { points: 0, lifetimePoints: 0 },
      });
      expect(tx.loyaltyAccount.findMany.mock.calls[0][0].where).toEqual({
        businessId: 'r-1',
        customerId: { in: [S, D] },
      });
      expect(res.moved).toMatchObject({ loyaltyPoints: 300 });
    });

    it('a negative duplicate balance moves too, so balance and ledger agree', async () => {
      const { service, tx } = makeMocks();
      tx.loyaltyAccount.findUniqueOrThrow.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id === 'la-s'
            ? { id: 'la-s', points: 1250, lifetimePoints: 2000, tier: 'silver' }
            : { id: 'la-d', points: -40, lifetimePoints: 100, tier: 'bronze' },
        ),
      );
      await service.merge('r-1', dto(), MANAGER);
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'la-s' },
          data: expect.objectContaining({ points: { increment: -40 } }),
        }),
      );
    });

    it('no survivor account → the duplicate account is re-pointed, no ledger rows', async () => {
      const { service, tx } = makeMocks({
        accounts: [
          {
            id: 'la-d',
            customerId: D,
            points: 300,
            lifetimePoints: 450,
            tier: 'bronze',
            tierId: null,
            loyaltyTier: null,
          },
        ],
      });
      const res = await service.merge('r-1', dto(), MANAGER);
      expect(tx.loyaltyAccount.update).toHaveBeenCalledWith({
        where: { id: 'la-d' },
        data: { customerId: S },
      });
      expect(tx.loyaltyTransaction.create).not.toHaveBeenCalled();
      expect(res.moved).toMatchObject({ loyaltyPoints: 300 });
    });

    it('consents are merged through the consent service inside the transaction', async () => {
      const { service, tx, consents } = makeMocks();
      await service.merge('r-1', dto(), MANAGER);
      expect(consents.mergeInto).toHaveBeenCalledWith(tx, 'r-1', S, D, MANAGER);
    });

    it('the customerMerge row records sides only, and the audit row carries no PII', async () => {
      const { service, tx } = makeMocks();
      await service.merge(
        'r-1',
        dto({ fieldChoices: { name: 'duplicate' } }),
        MANAGER,
      );

      const merge = tx.customerMerge.create.mock.calls[0][0].data;
      expect(merge).toMatchObject({
        businessId: 'r-1',
        survivorId: S,
        mergedId: D,
        performedBy: 'u-m',
        idempotencyKey: 'merge-key-1',
      });
      expect(merge.fieldChoices).toEqual({
        name: 'duplicate',
        phone: 'survivor',
        email: 'duplicate',
        address: 'survivor',
        taxId: 'survivor',
      });
      for (const v of Object.values(merge.fieldChoices))
        expect(['survivor', 'duplicate']).toContain(v);

      const audit = tx.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        businessId: 'r-1',
        action: 'customer.merge',
        resourceId: S,
      });
      const blob = JSON.stringify([merge, audit]);
      expect(blob).not.toMatch(/98765|98123|asha@|Asha|window seat|nuts/i);
    });
  });
});
