/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest mock args are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/catalog', () => ({
  withCatalogScope: (
    businessId: string,
    stmt: { sql: string; values: unknown[] },
  ) => ({
    sql: `WITH catalog_scope AS (…) ${stmt.sql}`,
    values: [businessId, ...stmt.values],
  }),
}));

import { BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { blindIndexCandidates } from 'src/lib/crypto/field-encryption';
import {
  FIND_DEFAULT_DAYS,
  ReturnsLookupService,
  billOf,
  containmentProbes,
} from './returns-lookup.service';
import { ReturnsController } from './returns.controller';

/**
 * CQ-14 (V-4, V-5): find the bill to return by phone (blind index), customer
 * or barcode; a customer's exchange credits for the pay screen.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const NOW = new Date('2026-11-15T10:00:00.000Z');
const DAY = 86_400_000;

const order = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  orderNumber: `ORD-${id}`,
  invoiceNumber: `INV2627/${id}`,
  createdAt: new Date('2026-11-10T08:00:00.000Z'),
  currency: 'INR',
  paymentStatus: 'paid',
  customerId: 'c-1',
  items: [
    { id: 'l1', name: 'Shirt', quantity: 2, variantId: 'v-m' },
    { id: 'l2', name: 'Cap', quantity: 1 },
  ],
  pricing: { total: 1499.5 },
  ...over,
});

function setup() {
  const prisma = {
    customer: { findMany: jest.fn().mockResolvedValue([{ id: 'c-1' }]) },
    order: { findMany: jest.fn().mockResolvedValue([order('o-1')]) },
    salesReturn: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn(),
  };
  return { prisma, service: new ReturnsLookupService(prisma as never) };
}

const sqlOf = (call: unknown[]) => (call[0] as { sql: string }).sql;
const valuesOf = (call: unknown[]) => (call[0] as { values: unknown[] }).values;

describe('ReturnsLookupService.findBills (CQ-14)', () => {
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

  it('finds by phone through the blind index, never the encrypted column', async () => {
    const { prisma, service } = setup();
    const res = await service.findBills(
      'b-1',
      { phone: '098765 43210' },
      { userId: 'u-1' },
      NOW,
    );
    const where = prisma.customer.findMany.mock.calls[0][0].where;
    expect(where.businessId).toBe('b-1');
    expect(where).not.toHaveProperty('phone');
    // The same index whichever way the cashier typed the number.
    const candidates = blindIndexCandidates('+919876543210');
    expect(candidates.length).toBeGreaterThan(0);
    expect(JSON.stringify(where.phoneIndex)).toContain(candidates[0]);
    expect(JSON.stringify(where)).not.toContain('9876543210');
    const orderWhere = prisma.order.findMany.mock.calls[0][0].where;
    expect(orderWhere).toMatchObject({
      businessId: 'b-1',
      deletedAt: null,
      status: 'completed',
      customerId: { in: ['c-1'] },
      paymentStatus: { in: ['paid', 'partially_refunded'] },
    });
    expect(res.bills[0]).toMatchObject({
      orderId: 'o-1',
      invoiceNumber: 'INV2627/o-1',
      total: 1499.5,
      itemCount: 3,
      itemNames: ['Shirt', 'Cap'],
      hasCustomer: true,
    });
    // Per bill only: nothing that adds bills up, and no contact details.
    expect(res).not.toHaveProperty('total');
    expect(JSON.stringify(res)).not.toMatch(/phone|9876543210/i);
    // The search is recorded with ids and flags only, never the number.
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      businessId: 'b-1',
      userId: 'u-1',
      action: 'returns.find',
      details: {
        byPhone: true,
        byCustomer: false,
        byBarcode: false,
        hit: true,
      },
    });
    expect(JSON.stringify(audit)).not.toContain('98765');
  });

  it('refuses a phone that is not a number (400), without searching', async () => {
    const { prisma, service } = setup();
    await expect(
      service.findBills(
        'b-1',
        { phone: 'not-a-phone' },
        { userId: 'u-1' },
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('no customer with that phone in this business: no bills, no order read', async () => {
    const { prisma, service } = setup();
    prisma.customer.findMany.mockResolvedValue([]);
    const res = await service.findBills(
      'b-1',
      { phone: '9876543210' },
      { userId: 'u-1' },
      NOW,
    );
    expect(res).toEqual({ bills: [], hasMore: false });
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('finds by customer id, scoped by the business (another business’s customer matches nothing)', async () => {
    const { prisma, service } = setup();
    await service.findBills(
      'b-1',
      { customerId: 'c-1' },
      { userId: 'u-1' },
      NOW,
    );
    expect(prisma.customer.findMany.mock.calls[0][0].where).toEqual({
      businessId: 'b-1',
      id: 'c-1',
    });
    prisma.customer.findMany.mockResolvedValue([]);
    const other = await service.findBills(
      'b-1',
      { customerId: 'c-of-b-2' },
      { userId: 'u-1' },
      NOW,
    );
    expect(other.bills).toEqual([]);
    expect(prisma.order.findMany).toHaveBeenCalledTimes(1);
  });

  it('is bounded to the last 90 days by default, newest first, a page at a time', async () => {
    const { prisma, service } = setup();
    prisma.order.findMany.mockResolvedValue(
      Array.from({ length: 3 }, (_, i) => order(`o-${i}`)),
    );
    const res = await service.findBills(
      'b-1',
      { customerId: 'c-1', limit: 2, offset: 4 },
      { userId: 'u-1' },
      NOW,
    );
    const args = prisma.order.findMany.mock.calls[0][0];
    expect(args.where.createdAt).toEqual({
      gte: new Date(NOW.getTime() - FIND_DEFAULT_DAYS * DAY),
      lt: NOW,
    });
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(args).toMatchObject({ take: 3, skip: 4 });
    expect(res.bills).toHaveLength(2);
    expect(res.hasMore).toBe(true);
  });

  it('refuses a window over a year, reversed, or with no search term', async () => {
    const { service } = setup();
    expect(() =>
      ReturnsLookupService.windowOf({
        from: '2025-01-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      ReturnsLookupService.windowOf({
        from: '2026-11-02T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
      }),
    ).toThrow(BadRequestException);
    await expect(
      service.findBills('b-1', {}, { userId: 'u-1' }, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('finds by barcode: variant/item in this business’s catalogs, then JSONB containment', async () => {
    const { prisma, service } = setup();
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { kind: 'variant', id: 'v-m' },
        { kind: 'item', id: 'i-cap' },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'o-1' }]);
    const res = await service.findBills(
      'b-1',
      { barcode: '8901234567890' },
      { userId: 'u-1' },
      NOW,
    );
    const resolve = prisma.$queryRaw.mock.calls[0];
    expect(sqlOf(resolve)).toContain('catalog_scope');
    expect(valuesOf(resolve)).toEqual(
      expect.arrayContaining(['b-1', '8901234567890']),
    );
    const find = prisma.$queryRaw.mock.calls[2];
    expect(sqlOf(find)).toMatch(/o\.business_id = \?/);
    expect(valuesOf(find)[0]).toBe('b-1');
    expect(sqlOf(find)).toMatch(
      /o\.items @> \?::jsonb OR o\.items @> \?::jsonb/,
    );
    expect(sqlOf(find)).toMatch(/o\.created_at >= .* AND o\.created_at < /s);
    expect(valuesOf(find)).toEqual(
      expect.arrayContaining([
        'b-1',
        '[{"variantId":"v-m"}]',
        '[{"menuItemId":"i-cap"}]',
      ]),
    );
    // Details read back for this business only, in the search's order.
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      businessId: 'b-1',
      id: { in: ['o-1'] },
    });
    expect(res.bills.map((b) => b.orderId)).toEqual(['o-1']);
  });

  it('ML-5: a barcode of a shared item also finds bills naming its old item and variant ids', async () => {
    const { prisma, service } = setup();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ kind: 'variant', id: 'y-m' }])
      .mockResolvedValueOnce([{ kind: 'variant', id: 'x-m' }])
      .mockResolvedValueOnce([{ id: 'o-old' }]);
    await service.findBills(
      'b-1',
      { barcode: '8901234567890' },
      { userId: 'u-1' },
      NOW,
    );
    const alias = prisma.$queryRaw.mock.calls[1];
    expect(sqlOf(alias)).toContain('catalog_item_aliases');
    expect(sqlOf(alias)).toMatch(/a\.business_id = \?/);
    expect(valuesOf(alias)).toContain('b-1');
    const find = prisma.$queryRaw.mock.calls[2];
    expect(valuesOf(find)).toEqual(
      expect.arrayContaining([
        '[{"variantId":"y-m"}]',
        '[{"variantId":"x-m"}]',
      ]),
    );
  });

  it('an unknown barcode finds nothing and reads no orders', async () => {
    const { prisma, service } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([]);
    const res = await service.findBills(
      'b-1',
      { barcode: 'NOPE' },
      { userId: 'u-1' },
      NOW,
    );
    expect(res.bills).toEqual([]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('phone and barcode together narrow to that customer’s bills', async () => {
    const { prisma, service } = setup();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ kind: 'variant', id: 'v-m' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    await service.findBills(
      'b-1',
      { phone: '9876543210', barcode: '890' },
      { userId: 'u-1' },
      NOW,
    );
    const find = prisma.$queryRaw.mock.calls[2];
    expect(sqlOf(find)).toContain('o.customer_id IN');
    expect(valuesOf(find)).toContain('c-1');
  });
});

describe('ReturnsLookupService.customerCredits (CQ-14)', () => {
  it('lists the customer’s live credits in this business, balances per credit', async () => {
    const { prisma, service } = setup();
    prisma.salesReturn.findMany.mockResolvedValue([
      {
        id: 'cr-1',
        orderId: 'o-src',
        currency: 'INR',
        creditAmount: 500,
        creditBalance: 120.5,
        creditExpiresAt: null,
        createdAt: NOW,
        order: { orderNumber: 'ORD-src', invoiceNumber: 'INV2627/000007' },
      },
    ]);
    const res = await service.customerCredits(
      'b-1',
      { customerId: 'c-1' },
      NOW,
    );
    const where = prisma.salesReturn.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      businessId: 'b-1',
      creditBalance: { gt: 0 },
      order: { businessId: 'b-1', customerId: 'c-1', deletedAt: null },
    });
    expect(prisma.salesReturn.findMany.mock.calls[0][0]).toMatchObject({
      orderBy: [
        { creditExpiresAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
      take: 21,
    });
    expect(res.hasMore).toBe(false);
    expect(where.OR).toEqual([
      { creditExpiresAt: null },
      { creditExpiresAt: { gt: NOW } },
    ]);
    expect(res.credits).toEqual([
      expect.objectContaining({
        creditId: 'cr-1',
        creditBalance: 120.5,
        usable: true,
        invoiceNumber: 'INV2627/000007',
      }),
    ]);
  });
});

describe('helpers', () => {
  it('containment probes name variants and items without variants', () => {
    expect(containmentProbes({ variantIds: ['v1'], itemIds: ['i1'] })).toEqual([
      '[{"variantId":"v1"}]',
      '[{"menuItemId":"i1"}]',
    ]);
  });

  it('billOf survives odd stored rows', () => {
    const b = billOf(order('o-9', { items: null, pricing: null }));
    expect(b).toMatchObject({ total: 0, itemCount: 0, itemNames: [] });
  });
});

describe('ReturnsController CQ-14 routes', () => {
  const reflector = new Reflector();
  const rolesOf = (name: 'findBills' | 'customerCredits') =>
    reflector.get<string[]>(
      BUSINESS_ROLES_KEY,
      Object.getOwnPropertyDescriptor(ReturnsController.prototype, name)?.value,
    );

  it('STAFF may find bills and see a customer’s credits; ACCOUNTANT may not', () => {
    for (const route of ['findBills', 'customerCredits'] as const) {
      expect(rolesOf(route)).toEqual(
        expect.arrayContaining(['staff', 'manager']),
      );
      expect(rolesOf(route)).not.toContain('accountant');
    }
  });

  it('hands the body to the lookup service', async () => {
    const lookup = {
      findBills: jest.fn().mockResolvedValue({ bills: [], hasMore: false }),
      customerCredits: jest.fn().mockResolvedValue({ credits: [] }),
    };
    const c = new ReturnsController({} as never, lookup as never);
    await c.findBills('b-1', { phone: '9876543210' }, {
      user: { id: 'u-1' },
    } as never);
    await c.customerCredits('b-1', { customerId: 'c-1' });
    expect(lookup.findBills).toHaveBeenCalledWith(
      'b-1',
      { phone: '9876543210' },
      { userId: 'u-1' },
    );
    expect(lookup.customerCredits).toHaveBeenCalledWith('b-1', {
      customerId: 'c-1',
    });
  });
});
