/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built prisma/tx mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/order', () => ({ OrderService: class {} }));

import { openText } from 'src/lib/crypto';
import { EstimateService } from './estimate.service';

/**
 * RX-70 EstimateService. Contracts:
 * - the server never trusts a client amount: a catalog line with a price is
 *   refused before anything is quoted, and what is stored (pricing JSON and
 *   the total columns) is the quote's result, not the request;
 * - an estimate posts nothing: create/update/setStatus/remove touch only the
 *   estimate tables (+ the business/customer reads), and create's
 *   transaction is exactly `estimateCounter.upsert` + `estimate.create`;
 * - the number comes from `estimate_counters` keyed by (business, FY) and is
 *   `EST2627/000001`-shaped; an estimate prefix equal to the invoice prefix
 *   is refused;
 * - STAFF write only when the business allows it, and only ever reach their
 *   own estimates; every estimate query is scoped by business;
 * - status moves follow the domain table; a change of terms on an accepted
 *   (expired) estimate sends it back to `sent`; a converted one stays.
 */

const B = 'biz-A';
const NOW = new Date('2026-11-05T06:00:00Z'); // 11:30 in Kolkata
const MANAGER = { userId: 'u-mgr', name: 'Meera', role: 'manager' };
const STAFF = { userId: 'u-staff', name: 'Sam', role: 'staff' };
const ACCOUNTANT = { userId: 'u-acc', name: 'Anil', role: 'accountant' };

const BUSINESS = {
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  settings: { tax: { invoicePrefix: 'INV' } },
  address: { country: 'in' },
};

/** Delegates an estimate may touch at all. */
const ALLOWED = new Set([
  'estimate',
  'estimateSettings',
  'estimateCounter',
  'business',
  'customer',
]);

const day = (key: string) => new Date(`${key}T00:00:00Z`);

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'est-1',
    businessId: B,
    number: 'EST2627/000001',
    financialYear: '2026-27',
    status: 'draft',
    customerId: null,
    walkInName: null,
    issuedOn: day('2026-11-01'),
    validUntil: day('2026-11-16'),
    notes: null,
    lines: [{ kind: 'catalog', menuItemId: 'm-1', quantity: 2 }],
    discount: null,
    pricing: { lines: [], totals: { total: '2000.00' } },
    currency: 'INR',
    total: '2000.00',
    createdBy: MANAGER.userId,
    createdAt: NOW,
    sentAt: null,
    acceptedAt: null,
    declinedAt: null,
    convertedAt: null,
    convertedOrderId: null,
    shareExpiresAt: null,
    ...over,
  };
}

/** What the till's quote answers for one catalog line + one typed line. */
function quoteResult() {
  return {
    currency: 'INR',
    lines: [
      {
        lineIndex: 0,
        menuItemId: 'm-1',
        name: 'Kettle',
        quantity: 2,
        basePrice: 1000,
        modifierUnitPrice: 0,
        totalPrice: 2000,
        taxRate: 18,
      },
    ],
    pricing: {
      subtotal: 2100,
      discountAmount: 50,
      taxAmount: 369.5,
      total: 2419.5,
      taxBreakdown: {
        regime: 'gst_india',
        items: [
          { itemId: 'line-0', taxRate: 18 },
          { itemId: 'manual-1', taxRate: 12 },
        ],
        componentTotals: {},
        rateSummary: [],
      },
    },
  };
}

/** A Prisma delegate name (not `$transaction`, not a promise's `then`). */
const isDelegateKey = (key: string | symbol): key is string =>
  typeof key === 'string' && !key.startsWith('$') && key !== 'then';

/** Records every `delegate.method` reached through a mock client. */
function tracked<T extends Record<string, any>>(target: T, log: string[]): T {
  return new Proxy(target, {
    get(t, key: string | symbol) {
      const value = t[key as string];
      if (!isDelegateKey(key)) return value;
      const delegate = value ?? {};
      return new Proxy(delegate, {
        get(d, m: string | symbol) {
          log.push(`${key}.${String(m)}`);
          return d[m as string] ?? jest.fn().mockResolvedValue(null);
        },
      });
    },
  });
}

interface Opts {
  settings?: Record<string, unknown> | null;
  estimate?: Record<string, unknown> | null;
  counter?: number;
  updated?: number;
}

function setup(o: Opts = {}) {
  const log: string[] = [];
  const txLog: string[] = [];
  const estimate = o.estimate === null ? null : row(o.estimate);
  const tx = tracked(
    {
      estimateCounter: {
        upsert: jest.fn().mockResolvedValue({ lastNumber: o.counter ?? 1 }),
      },
      estimate: {
        create: jest.fn(({ data }: any) =>
          Promise.resolve(row({ id: 'est-new', ...data })),
        ),
      },
    },
    txLog,
  );
  const raw = {
    estimateSettings: {
      findFirst: jest.fn().mockResolvedValue(o.settings ?? null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    estimateCounter: { findFirst: jest.fn().mockResolvedValue(null) },
    business: { findUnique: jest.fn().mockResolvedValue(BUSINESS) },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ id: 'cust-1' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    estimate: {
      findFirst: jest.fn().mockResolvedValue(estimate),
      findMany: jest.fn().mockResolvedValue(estimate ? [estimate] : []),
      count: jest.fn().mockResolvedValue(estimate ? 1 : 0),
      groupBy: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: o.updated ?? 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
  };
  const prisma = tracked(raw, log);
  const orders = { quoteOrder: jest.fn().mockResolvedValue(quoteResult()) };
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const service = new EstimateService(
    prisma as any,
    orders as any,
    audit as any,
  );
  const delegates = () => new Set(log.map((l) => l.split('.')[0]));
  return { service, raw, tx, txLog, orders, audit, delegates };
}

const LINES = [
  { kind: 'catalog', menuItemId: 'm-1', quantity: 2 },
  { kind: 'manual', name: 'Fitting', quantity: 1, unitPrice: 100, taxRate: 12 },
];

const createDto = (over: Record<string, unknown> = {}) =>
  ({ lines: LINES, discount: { type: 'fixed', value: 50 }, ...over }) as any;

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: any) => e.getResponse().code as string,
  );

/** Every `where` an estimate-domain mock was called with. */
function wheres(raw: Record<string, any>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const name of [
    'estimate',
    'estimateSettings',
    'estimateCounter',
    'customer',
  ]) {
    for (const fn of Object.values<jest.Mock>(raw[name])) {
      for (const [arg] of fn.mock.calls) if (arg?.where) out.push(arg.where);
    }
  }
  return out;
}

const scoped = (w: any): boolean =>
  w.businessId !== undefined ||
  (Array.isArray(w.AND) && w.AND.some((x: any) => x.businessId !== undefined));

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(NOW);
});
afterEach(() => jest.useRealTimers());

describe('settings and the number series', () => {
  it('next number from the estimate counter of this FY, EST2627/000001 shaped', async () => {
    const { service, raw } = setup();
    raw.estimateCounter.findFirst.mockResolvedValue({ lastNumber: 41 });
    const s = await service.getSettings(B);
    expect(s.nextNumber).toBe('EST2627/000042');
    expect(raw.estimateCounter.findFirst.mock.calls[0][0].where).toEqual({
      businessId: B,
      financialYear: '2026-27',
    });
  });

  it('refuses a prefix equal to the invoice prefix (any case) and writes nothing', async () => {
    const { service, raw } = setup();
    await expect(
      codeOf(service.updateSettings(B, { prefix: 'inv' } as any, MANAGER)),
    ).resolves.toBe('ESTIMATE_PREFIX_INVALID');
    expect(raw.estimateSettings.upsert).not.toHaveBeenCalled();
  });

  it('stores a valid prefix upper-cased, keyed by business', async () => {
    const { service, raw } = setup();
    await service.updateSettings(
      B,
      { prefix: 'qt', staffCanCreate: true },
      MANAGER,
    );
    const arg = raw.estimateSettings.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ businessId: B });
    expect(arg.create).toMatchObject({
      businessId: B,
      prefix: 'QT',
      staffCanCreate: true,
    });
  });
});

describe('create', () => {
  it('numbers from estimate_counters (business, FY) inside the transaction', async () => {
    const { service, tx, txLog } = setup({ counter: 7 });
    await service.create(B, MANAGER, createDto());
    expect(txLog).toEqual(['estimateCounter.upsert', 'estimate.create']);
    const upsert = tx.estimateCounter.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({
      businessId_financialYear: { businessId: B, financialYear: '2026-27' },
    });
    expect(upsert.update).toEqual({ lastNumber: { increment: 1 } });
    const data = (tx.estimate.create as jest.Mock).mock.calls[0][0].data;
    expect(data.number).toBe('EST2627/000007');
    expect(data.number).toMatch(/^EST\d{4}\/\d{6}$/);
  });

  it('uses the business prefix', async () => {
    const { service, tx } = setup({
      counter: 3,
      settings: { validityDays: 15, prefix: 'QT', staffCanCreate: false },
    });
    await service.create(B, MANAGER, createDto());
    expect((tx.estimate.create as jest.Mock).mock.calls[0][0].data.number).toBe(
      'QT2627/000003',
    );
  });

  it('quotes catalog lines without a price; the typed line rides as an extra line', async () => {
    const { service, orders } = setup();
    await service.create(B, MANAGER, createDto());
    const [biz, dto, actor, extra] = orders.quoteOrder.mock.calls[0];
    expect(biz).toBe(B);
    expect(dto.items).toEqual([
      expect.not.objectContaining({ basePrice: expect.anything() }),
    ]);
    expect(actor).toEqual({ userId: MANAGER.userId, role: 'manager' });
    expect(extra).toEqual([
      expect.objectContaining({ id: 'manual-1', totalPrice: 100, taxRate: 12 }),
    ]);
  });

  it('stores the quote result, not the request', async () => {
    const { service, tx } = setup();
    await service.create(B, MANAGER, createDto());
    const data = (tx.estimate.create as jest.Mock).mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: B,
      status: 'draft',
      currency: 'INR',
      total: '2419.50',
      taxTotal: '369.50',
      subtotal: '2100.00',
      createdBy: MANAGER.userId,
    });
    expect(data.pricing.totals.total).toBe('2419.50');
    expect(data.pricing.lines[0]).toMatchObject({
      unitPrice: '1000.00',
      amount: '2000.00',
    });
    expect(data.pricing.lines[1]).toMatchObject({
      kind: 'manual',
      taxRate: 12,
    });
  });

  it('a catalog line with a client price is refused before any quote or write', async () => {
    const { service, orders, raw } = setup();
    const lines = [
      { kind: 'catalog', menuItemId: 'm-1', quantity: 1, unitPrice: 1 },
    ];
    await expect(
      codeOf(service.create(B, MANAGER, createDto({ lines }))),
    ).resolves.toBe('ESTIMATE_LINE_INVALID');
    expect(orders.quoteOrder).not.toHaveBeenCalled();
    expect(raw.$transaction).not.toHaveBeenCalled();
  });

  it('posts nothing: only the estimate tables and business/customer reads', async () => {
    const { service, delegates } = setup();
    await service.create(B, MANAGER, createDto({ customerId: 'cust-1' }));
    for (const d of delegates()) expect(ALLOWED).toContain(d);
  });

  it('seals a walk-in name and scrubs contact details out of the notes', async () => {
    const { service, tx } = setup();
    await service.create(
      B,
      MANAGER,
      createDto({ walkInName: ' Ravi ', notes: 'Call me on 9876543210' }),
    );
    const data = (tx.estimate.create as jest.Mock).mock.calls[0][0].data;
    expect(openText(data.walkInName)).toBe('Ravi');
    expect(openText(data.notes)).not.toContain('9876543210');
  });

  it('refuses a customer and a walk-in name together', async () => {
    const { service } = setup();
    await expect(
      codeOf(
        service.create(
          B,
          MANAGER,
          createDto({ customerId: 'c', walkInName: 'Ravi' }),
        ),
      ),
    ).resolves.toBe('ESTIMATE_INVALID');
  });

  it('refuses a customer that is not this business’s', async () => {
    const { service, raw } = setup();
    raw.customer.findFirst.mockResolvedValue(null);
    await expect(
      codeOf(service.create(B, MANAGER, createDto({ customerId: 'other' }))),
    ).resolves.toBe('ESTIMATE_INVALID');
    expect(raw.customer.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'other',
      businessId: B,
    });
  });

  it('refuses a validity before the estimate date', async () => {
    const { service } = setup();
    await expect(
      codeOf(
        service.create(
          B,
          MANAGER,
          createDto({ issuedOn: '2026-11-05', validUntil: '2026-11-04' }),
        ),
      ),
    ).resolves.toBe('ESTIMATE_INVALID');
  });
});

describe('who may write', () => {
  const STAFF_OFF = { validityDays: 15, prefix: 'EST', staffCanCreate: false };
  const STAFF_ON = { ...STAFF_OFF, staffCanCreate: true };

  it.each([
    ['price', (s: EstimateService) => s.price(B, STAFF, createDto())],
    ['create', (s: EstimateService) => s.create(B, STAFF, createDto())],
    [
      'update',
      (s: EstimateService) =>
        s.update(B, STAFF, 'est-1', { notes: 'x' } as any),
    ],
  ])(
    'STAFF with staffCanCreate off: %s → ESTIMATE_STAFF_DISABLED',
    async (_n, call) => {
      const { service, orders, raw } = setup({ settings: STAFF_OFF });
      await expect(codeOf(call(service))).resolves.toBe(
        'ESTIMATE_STAFF_DISABLED',
      );
      expect(orders.quoteOrder).not.toHaveBeenCalled();
      expect(raw.estimate.updateMany).not.toHaveBeenCalled();
      expect(raw.$transaction).not.toHaveBeenCalled();
    },
  );

  it('an accountant never writes, even with staffCanCreate on', async () => {
    const { service } = setup({ settings: STAFF_ON });
    await expect(
      codeOf(service.create(B, ACCOUNTANT, createDto())),
    ).resolves.toBe('ESTIMATE_STAFF_DISABLED');
  });

  it('STAFF with it on: the estimate is theirs', async () => {
    const { service, tx } = setup({ settings: STAFF_ON });
    await service.create(B, STAFF, createDto());
    expect(
      (tx.estimate.create as jest.Mock).mock.calls[0][0].data.createdBy,
    ).toBe(STAFF.userId);
  });
});

describe('STAFF scoping and tenant scope', () => {
  it("STAFF reads are scoped to createdBy; another STAFF's estimate is ESTIMATE_NOT_FOUND", async () => {
    const { service, raw } = setup({ estimate: null });
    await expect(codeOf(service.get(B, STAFF, 'est-1'))).resolves.toBe(
      'ESTIMATE_NOT_FOUND',
    );
    expect(raw.estimate.findFirst.mock.calls[0][0].where).toEqual({
      id: 'est-1',
      businessId: B,
      createdBy: STAFF.userId,
    });
  });

  it('a manager reads the whole business', async () => {
    const { service, raw } = setup();
    await service.get(B, MANAGER, 'est-1');
    expect(raw.estimate.findFirst.mock.calls[0][0].where).toEqual({
      id: 'est-1',
      businessId: B,
    });
  });

  it('STAFF list: rows, count and funnel all scoped to them; no money values', async () => {
    const { service, raw } = setup({
      settings: { validityDays: 15, prefix: 'EST', staffCanCreate: true },
    });
    const res = await service.list(B, STAFF, {});
    const scope = { businessId: B, createdBy: STAFF.userId };
    expect(raw.estimate.findMany.mock.calls[0][0].where.AND[0]).toEqual(scope);
    for (const [arg] of raw.estimate.count.mock.calls) {
      const w = arg.where.AND ? arg.where.AND[0] : arg.where;
      expect(w).toMatchObject(scope);
    }
    for (const [arg] of raw.estimate.groupBy.mock.calls) {
      expect(arg.where).toMatchObject(scope);
    }
    expect(res.funnel.openValue).toBeNull();
    expect(res.funnel.convertedValue).toBeNull();
    expect(res.can.seeTotals).toBe(false);
  });

  it('every estimate query of a full lifecycle carries businessId', async () => {
    const { service, raw } = setup({ estimate: { status: 'sent' } });
    await service.create(B, MANAGER, createDto({ customerId: 'cust-1' }));
    await service.list(B, MANAGER, { status: 'expired' } as any);
    await service.update(B, MANAGER, 'est-1', { notes: 'n' });
    await service.setStatus(B, MANAGER, 'est-1', 'accepted');
    await service.remove(B, MANAGER, 'est-1');
    const all = wheres(raw);
    expect(all.length).toBeGreaterThan(10);
    for (const w of all) expect(scoped(w)).toBe(true);
  });
});

describe('status moves', () => {
  it('an invalid move is ESTIMATE_STATUS_INVALID and writes nothing', async () => {
    const { service, raw } = setup({ estimate: { status: 'draft' } });
    await expect(
      codeOf(service.setStatus(B, MANAGER, 'est-1', 'accepted')),
    ).resolves.toBe('ESTIMATE_STATUS_INVALID');
    expect(raw.estimate.updateMany).not.toHaveBeenCalled();
  });

  it('a converted estimate cannot be moved', async () => {
    const { service } = setup({ estimate: { status: 'converted' } });
    await expect(
      codeOf(service.setStatus(B, MANAGER, 'est-1', 'sent')),
    ).resolves.toBe('ESTIMATE_STATUS_INVALID');
  });

  it('sent → accepted: conditional on the status it was read in', async () => {
    const { service, raw, delegates } = setup({ estimate: { status: 'sent' } });
    await service.setStatus(B, MANAGER, 'est-1', 'accepted');
    const arg = raw.estimate.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'est-1', businessId: B, status: 'sent' });
    expect(arg.data).toMatchObject({
      status: 'accepted',
      acceptedAt: NOW,
      declinedAt: null,
    });
    for (const d of delegates()) expect(ALLOWED).toContain(d);
  });

  it('a move that lost a race is ESTIMATE_STATUS_INVALID', async () => {
    const { service } = setup({ estimate: { status: 'sent' }, updated: 0 });
    await expect(
      codeOf(service.setStatus(B, MANAGER, 'est-1', 'declined')),
    ).resolves.toBe('ESTIMATE_STATUS_INVALID');
  });
});

describe('update', () => {
  it('an accepted estimate in date cannot be changed', async () => {
    const { service, orders, raw } = setup({
      estimate: { status: 'accepted' },
    });
    await expect(
      codeOf(service.update(B, MANAGER, 'est-1', { notes: 'x' } as any)),
    ).resolves.toBe('ESTIMATE_STATUS_INVALID');
    expect(orders.quoteOrder).not.toHaveBeenCalled();
    expect(raw.estimate.updateMany).not.toHaveBeenCalled();
  });

  it('a declined estimate cannot be changed', async () => {
    const { service } = setup({ estimate: { status: 'declined' } });
    await expect(
      codeOf(service.update(B, MANAGER, 'est-1', {} as any)),
    ).resolves.toBe('ESTIMATE_STATUS_INVALID');
  });

  it('an expired accepted estimate, re-dated, goes back to sent and is repriced', async () => {
    const { service, raw, orders } = setup({
      estimate: {
        status: 'accepted',
        validUntil: day('2026-11-01'),
        acceptedAt: NOW,
      },
    });
    await service.update(B, MANAGER, 'est-1', {
      validUntil: '2026-11-20',
    });
    expect(orders.quoteOrder).toHaveBeenCalledTimes(1);
    const arg = raw.estimate.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      id: 'est-1',
      businessId: B,
      status: 'accepted',
    });
    expect(arg.data).toMatchObject({
      status: 'sent',
      acceptedAt: null,
      validUntil: day('2026-11-20'),
      total: '2419.50',
    });
  });

  it('a sent estimate keeps its status; totals come from the new quote', async () => {
    const { service, raw, delegates } = setup({ estimate: { status: 'sent' } });
    await service.update(B, MANAGER, 'est-1', { lines: LINES } as any);
    const data = raw.estimate.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('status');
    expect(data.total).toBe('2419.50');
    for (const d of delegates()) expect(ALLOWED).toContain(d);
  });
});

describe('remove', () => {
  it('refuses a converted estimate', async () => {
    const { service, raw } = setup({
      estimate: { status: 'converted', convertedOrderId: 'o-1' },
    });
    await expect(codeOf(service.remove(B, MANAGER, 'est-1'))).resolves.toBe(
      'ESTIMATE_STATUS_INVALID',
    );
    expect(raw.estimate.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes only an unconverted estimate of this business', async () => {
    const { service, raw, delegates } = setup({ estimate: { status: 'sent' } });
    await expect(service.remove(B, MANAGER, 'est-1')).resolves.toEqual({
      deleted: true,
    });
    expect(raw.estimate.deleteMany.mock.calls[0][0].where).toEqual({
      id: 'est-1',
      businessId: B,
      convertedOrderId: null,
      status: { not: 'converted' },
    });
    for (const d of delegates()) expect(ALLOWED).toContain(d);
  });

  it('a delete that matched nothing (converted meanwhile) is ESTIMATE_NOT_FOUND', async () => {
    const { service, raw } = setup({ estimate: { status: 'sent' } });
    raw.estimate.deleteMany.mockResolvedValue({ count: 0 });
    await expect(codeOf(service.remove(B, MANAGER, 'est-1'))).resolves.toBe(
      'ESTIMATE_NOT_FOUND',
    );
  });
});

describe('markSent (sharing a draft)', () => {
  it('only a draft of this business moves to sent', async () => {
    const { service, raw } = setup();
    await service.markSent(B, 'est-1', MANAGER.userId);
    const arg = raw.estimate.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'est-1', businessId: B, status: 'draft' });
    expect(arg.data).toMatchObject({ status: 'sent', sentAt: NOW });
  });
});

describe('with field encryption on', () => {
  const saved = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = saved;
  });

  it('the walk-in name and notes are stored sealed and open back', async () => {
    const { service, tx } = setup();
    await service.create(
      B,
      MANAGER,
      createDto({ walkInName: 'Ravi', notes: 'Deliver Monday' }),
    );
    const data = (tx.estimate.create as jest.Mock).mock.calls[0][0].data;
    expect(data.walkInName).not.toContain('Ravi');
    expect(data.notes).not.toContain('Deliver');
    expect(openText(data.walkInName)).toBe('Ravi');
    expect(openText(data.notes)).toBe('Deliver Monday');
  });

  it('an edit re-seals the walk-in name, never plaintext', async () => {
    const { service, raw } = setup({ estimate: { status: 'sent' } });
    await service.update(B, MANAGER, 'est-1', { walkInName: 'Ravi K' });
    const data = raw.estimate.updateMany.mock.calls[0][0].data;
    expect(data.walkInName).not.toContain('Ravi');
    expect(openText(data.walkInName)).toBe('Ravi K');
  });
});
