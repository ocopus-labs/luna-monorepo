import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// CH-2 characterisation: pins today's behaviour of the guest payment starts
// (UPI QR, Dodo checkout, self-report), the public seller/invoice block and
// the QR place's lost-race path before the service is split into steps.
// These must pass unchanged before and after the refactor. CH-2b changed
// some on purpose (one payable-status rule, currency minor units, the
// self-report slack, clearing a failed Dodo start): those tests say CH-2b.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/modules/payment', () =>
  require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
);
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/lib/crypto', () => ({
  ...jest.requireActual('src/lib/crypto/contact-seal'),
  buildEncryptedCustomerPii: () => ({ phone: 'enc' }),
  customerPhoneIndex: () => 'idx',
  findOrCreateCustomerByPhone: jest.requireActual('src/lib/crypto/customer-pii')
    .findOrCreateCustomerByPhone,
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => 'ORD-NEW',
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: jest.requireActual('src/lib/common/utils/phone.util')
    .normalizePhone,
}));
// The payment-start stamp has its own spec; here it only records the call.
const DODO_START = {
  businessId: 'r-1',
  orderId: 'o-1',
  gateway: 'dodo',
  startId: 'start-1',
  previous: {},
};
const markPaymentStarted = jest.fn(async (..._args: unknown[]) => DODO_START);
const clearPaymentStarted = jest.fn(async (..._args: unknown[]) => true);
jest.mock('src/lib/payments', () => ({
  ...jest.requireActual('src/lib/payments'),
  markPaymentStarted: (...args: unknown[]) => markPaymentStarted(...args),
  clearPaymentStarted: (...args: unknown[]) => clearPaymentStarted(...args),
}));
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

import { Logger } from '@nestjs/common';
import {
  setQrCounterStoreForTests,
  type QrCounterStore,
} from 'src/lib/qr-abuse';
import { CustomerOrderService } from './customer-order.service';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

type Row = Record<string, any>;

const codeOf = (err: any) => err?.getResponse?.()?.code;
const statusOf = (err: any) => err?.getStatus?.();
const messageOf = (err: any) => {
  const r = err?.getResponse?.();
  return typeof r === 'string' ? r : (r?.message ?? err?.message);
};

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterAll(() => jest.restoreAllMocks());
beforeEach(() => {
  markPaymentStarted.mockClear();
  clearPaymentStarted.mockReset();
  clearPaymentStarted.mockResolvedValue(true);
});

const order = (o: Row = {}): Row => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  dailyNumber: 4,
  orderSource: 'online',
  orderType: 'takeaway',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 450,
  pricing: { total: 450 },
  currency: 'INR',
  trackingToken: 'tok',
  customerInfo: { name: 'Meera', phone: '+919876543210', trackingToken: 'tok' },
  timestamps: {},
  items: [],
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

/** A service over one order row and hand-built collaborators. */
function harness(
  row: Row | null,
  opts: {
    business?: Row | null;
    dodoConfigured?: boolean;
    /** The Dodo order product's currency (CH-2b). */
    dodoCurrency?: string;
    payment?: Row;
    gateway?: Row;
    dodoCheckout?: jest.Mock;
  } = {},
) {
  const business =
    opts.business === undefined
      ? { id: 'r-1', status: 'active', name: 'Cafe', slug: 'cafe' }
      : opts.business;
  const prisma: Row = {
    business: { findUnique: jest.fn(async () => business) },
    order: {
      findUnique: jest.fn(async () => (row ? structuredClone(row) : null)),
    },
    payment: opts.payment ?? {},
  };
  const upi = {
    generatePaymentQr: jest.fn(async () => ({ dataUrl: 'data:,' })),
  };
  const dodo = {
    isOrderPaymentConfigured: () => opts.dodoConfigured ?? true,
    orderPaymentCurrency: () => opts.dodoCurrency ?? 'INR',
    createOrderPaymentCheckout:
      opts.dodoCheckout ??
      jest.fn(async () => ({ checkoutUrl: 'https://x', sessionId: 's-1' })),
  };
  const gateway = opts.gateway ?? { emitOrderUpdated: jest.fn() };
  const service = new CustomerOrderService(
    prisma as never,
    gateway as never,
    upi as never,
    {} as never,
    dodo as never,
    {} as never,
  );
  return { service, prisma, upi, dodo, gateway };
}

const RETURN = 'http://localhost:5199/order/track/tok';
let prevFrontend: string | undefined;
beforeAll(() => {
  prevFrontend = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = 'http://localhost:5199';
});
afterAll(() => {
  process.env.FRONTEND_URL = prevFrontend;
});

describe('createDodoPaymentSession (characterisation)', () => {
  it('refuses a return URL off this site before anything else', async () => {
    const h = harness(order());
    const err = await h.service
      .createDodoPaymentSession('tok', 'https://evil.example/x')
      .catch((e) => e);
    expect(codeOf(err)).toBe('INVALID_RETURN_URL');
    expect(h.prisma.order.findUnique).not.toHaveBeenCalled();
  });

  it('answers null without reading the order when Dodo is not configured', async () => {
    const h = harness(order(), { dodoConfigured: false });
    await expect(
      h.service.createDodoPaymentSession('tok', RETURN),
    ).resolves.toBeNull();
    expect(h.prisma.order.findUnique).not.toHaveBeenCalled();
  });

  it('404s an unknown or deleted order', async () => {
    for (const row of [null, order({ deletedAt: new Date() })]) {
      const err = await harness(row)
        .service.createDodoPaymentSession('tok', RETURN)
        .catch((e) => e);
      expect(statusOf(err)).toBe(404);
    }
  });

  it('refuses a suspended business', async () => {
    const err = await harness(order(), {
      business: { id: 'r-1', status: 'suspended' },
    })
      .service.createDodoPaymentSession('tok', RETURN)
      .catch((e) => e);
    expect(statusOf(err)).toBeGreaterThanOrEqual(400);
    expect(markPaymentStarted).not.toHaveBeenCalled();
  });

  it.each(['paid', 'partially_refunded', 'refunded'])(
    '400s an order already %s',
    async (paymentStatus) => {
      const err = await harness(order({ paymentStatus }))
        .service.createDodoPaymentSession('tok', RETURN)
        .catch((e) => e);
      expect(statusOf(err)).toBe(400);
      expect(messageOf(err)).toBe('Order is already paid');
    },
  );

  it('400s a cancelled order', async () => {
    const err = await harness(order({ status: 'cancelled' }))
      .service.createDodoPaymentSession('tok', RETURN)
      .catch((e) => e);
    expect(messageOf(err)).toBe('This order was cancelled');
  });

  it('answers null for a till order (paid at the counter)', async () => {
    const h = harness(order({ orderSource: 'pos' }));
    await expect(
      h.service.createDodoPaymentSession('tok', RETURN),
    ).resolves.toBeNull();
    expect(markPaymentStarted).not.toHaveBeenCalled();
  });

  it('400s when nothing is due', async () => {
    const err = await harness(order({ balanceDue: 0.004 }))
      .service.createDodoPaymentSession('tok', RETURN)
      .catch((e) => e);
    expect(messageOf(err)).toBe('Order has no payable amount');
    expect(markPaymentStarted).not.toHaveBeenCalled();
  });

  it('marks the start, then charges the balance due in paise with the order currency', async () => {
    const h = harness(
      order({
        balanceDue: '123.456',
        currency: null,
        customerInfo: { trackingToken: 'tok' },
      }),
    );
    const res = await h.service.createDodoPaymentSession('tok', RETURN);
    expect(res).toEqual({ checkoutUrl: 'https://x', sessionId: 's-1' });
    expect(markPaymentStarted).toHaveBeenCalledWith(
      h.prisma,
      'r-1',
      'o-1',
      'dodo',
    );
    expect(h.dodo.createOrderPaymentCheckout).toHaveBeenCalledWith({
      orderId: 'o-1',
      orderNumber: 'ORD-1',
      trackingToken: 'tok',
      businessId: 'r-1',
      amountInSmallestUnit: 12346,
      currency: 'INR',
      customerName: 'Customer',
      customerPhone: '',
      returnUrl: RETURN,
    });
  });

  it('turns a gateway failure into a 400 "checkout unavailable"', async () => {
    const h = harness(order(), {
      dodoCheckout: jest.fn(async () => {
        throw new Error('down');
      }),
    });
    const err = await h.service
      .createDodoPaymentSession('tok', RETURN)
      .catch((e) => e);
    expect(statusOf(err)).toBe(400);
    expect(messageOf(err)).toBe(
      'Payment checkout unavailable. Please try again.',
    );
  });

  // What the (mocked) markPaymentStarted returned: the clear gets exactly it.
  const dodoStart = DODO_START;
  const failingCheckout = () =>
    jest.fn(async () => {
      throw new Error('down');
    });

  it('CH-2b: a gateway failure clears the payment start it made', async () => {
    const h = harness(order(), { dodoCheckout: failingCheckout() });
    await h.service.createDodoPaymentSession('tok', RETURN).catch((e) => e);
    expect(clearPaymentStarted).toHaveBeenCalledTimes(1);
    expect(clearPaymentStarted).toHaveBeenCalledWith(h.prisma, dodoStart);
  });

  it('CH-2b: a failing clear is logged; the guest still gets "checkout unavailable"', async () => {
    clearPaymentStarted.mockRejectedValueOnce(new Error('db down'));
    const h = harness(order(), { dodoCheckout: failingCheckout() });
    const err = await h.service
      .createDodoPaymentSession('tok', RETURN)
      .catch((e) => e);
    expect(messageOf(err)).toBe(
      'Payment checkout unavailable. Please try again.',
    );
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('Could not clear the payment start on order o-1'),
    );
  });

  it('CH-2b: no checkout from Dodo (null) clears the start and answers null', async () => {
    const h = harness(order(), { dodoCheckout: jest.fn(async () => null) });
    await expect(
      h.service.createDodoPaymentSession('tok', RETURN),
    ).resolves.toBeNull();
    expect(clearPaymentStarted).toHaveBeenCalledWith(h.prisma, dodoStart);
  });

  it('CH-2b: a created checkout keeps the start', async () => {
    const h = harness(order());
    await h.service.createDodoPaymentSession('tok', RETURN);
    expect(clearPaymentStarted).not.toHaveBeenCalled();
  });

  it.each([
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
    ['USD', 12.5, 1250],
  ])(
    "CH-2b: a %s order is charged in that currency's smallest unit",
    async (currency, balanceDue, minor) => {
      // The Dodo order product is priced in the order's currency.
      const h = harness(order({ currency, balanceDue }), {
        dodoCurrency: currency,
      });
      await h.service.createDodoPaymentSession('tok', RETURN);
      expect(h.dodo.createOrderPaymentCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ amountInSmallestUnit: minor, currency }),
      );
    },
  );

  it("CH-2b: an order not in the Dodo product's currency is not offered (null, nothing marked)", async () => {
    const h = harness(order({ currency: 'JPY', balanceDue: 1200 }));
    await expect(
      h.service.createDodoPaymentSession('tok', RETURN),
    ).resolves.toBeNull();
    expect(markPaymentStarted).not.toHaveBeenCalled();
    expect(h.dodo.createOrderPaymentCheckout).not.toHaveBeenCalled();
  });
});

describe('generatePublicPaymentQr (characterisation)', () => {
  it('without a token: the client amount and note', async () => {
    const h = harness(null);
    await h.service.generatePublicPaymentQr('cafe', 99.5, 'Tip');
    expect(h.upi.generatePaymentQr).toHaveBeenCalledWith('r-1', 99.5, 'Tip');
    expect(h.prisma.order.findUnique).not.toHaveBeenCalled();
  });

  it('without a token or a positive amount: 400', async () => {
    for (const amount of [undefined, 0, -5]) {
      const err = await harness(null)
        .service.generatePublicPaymentQr('cafe', amount)
        .catch((e) => e);
      expect(messageOf(err)).toBe('An amount or a tracking token is required');
    }
  });

  it("another business's token is a 404", async () => {
    const err = await harness(order({ businessId: 'r-2' }))
      .service.generatePublicPaymentQr('cafe', undefined, undefined, 'tok')
      .catch((e) => e);
    expect(statusOf(err)).toBe(404);
  });

  it('a cancelled order: 400; a till order: 409 SELF_REPORT_NOT_AVAILABLE', async () => {
    const cancelled = await harness(order({ status: 'cancelled' }))
      .service.generatePublicPaymentQr('cafe', undefined, undefined, 'tok')
      .catch((e) => e);
    expect(messageOf(cancelled)).toBe('This order was cancelled');
    const till = await harness(order({ orderSource: 'pos' }))
      .service.generatePublicPaymentQr('cafe', undefined, undefined, 'tok')
      .catch((e) => e);
    expect(statusOf(till)).toBe(409);
    expect(codeOf(till)).toBe('SELF_REPORT_NOT_AVAILABLE');
  });

  it.each(['paid', 'partially_refunded', 'refunded'])(
    'CH-2b: a %s order: 400 "already paid", even with money on balanceDue',
    async (paymentStatus) => {
      const h = harness(order({ paymentStatus, balanceDue: 50 }));
      const err = await h.service
        .generatePublicPaymentQr('cafe', undefined, undefined, 'tok')
        .catch((e) => e);
      expect(statusOf(err)).toBe(400);
      expect(messageOf(err)).toBe('Order is already paid');
      expect(h.upi.generatePaymentQr).not.toHaveBeenCalled();
    },
  );

  it('CH-2b: a partly paid order draws its balance', async () => {
    const h = harness(order({ paymentStatus: 'partial', balanceDue: 120.5 }));
    await h.service.generatePublicPaymentQr('cafe', undefined, 'x', 'tok');
    expect(h.upi.generatePaymentQr).toHaveBeenCalledWith('r-1', 120.5, 'x');
  });

  it('nothing due: 400', async () => {
    const err = await harness(order({ balanceDue: 0 }))
      .service.generatePublicPaymentQr('cafe', 10, undefined, 'tok')
      .catch((e) => e);
    expect(messageOf(err)).toBe('Nothing is due on this order');
  });

  it('with a token: the rounded balance; the note falls back to the order number', async () => {
    const h = harness(order({ dailyNumber: null, balanceDue: '10.005' }));
    await h.service.generatePublicPaymentQr('cafe', 1, undefined, 'tok');
    expect(h.upi.generatePaymentQr).toHaveBeenCalledWith(
      'r-1',
      Math.round(10.005 * 100) / 100,
      'Order ORD-1',
    );
    const withNote = harness(order());
    await withNote.service.generatePublicPaymentQr('cafe', 1, 'Mine', 'tok');
    expect(withNote.upi.generatePaymentQr).toHaveBeenCalledWith(
      'r-1',
      450,
      'Mine',
    );
  });
});

describe('createCustomerPayment (characterisation)', () => {
  /** Each given key of `where` (of `keys`) equals the row's. */
  const fieldsMatch = (row: Row, where: Row, keys: string[]) =>
    keys.every((k) => where[k] === undefined || row[k] === where[k]);

  /** A payment table with a unique idempotency key, enough for the flows. */
  function payments(rows: Row[] = [], opts: { createError?: unknown } = {}) {
    const table = {
      rows,
      findFirst: jest.fn(async ({ where }: any) => {
        const r = rows.find((p) =>
          fieldsMatch(p, where, ['id', 'idempotencyKey']),
        );
        return r ? { ...r } : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter(
          (p) =>
            p.id === where.id && fieldsMatch(p, where, ['status', 'deletedAt']),
        );
        hit.forEach((p) => Object.assign(p, data));
        return { count: hit.length };
      }),
      create: jest.fn(async ({ data }: any) => {
        if (opts.createError) throw opts.createError;
        const row = { id: `p-${rows.length + 1}`, deletedAt: null, ...data };
        rows.push(row);
        return { ...row };
      }),
    };
    return table;
  }
  const dto = (o: Row = {}) => ({
    amount: 450,
    method: 'upi',
    transactionReference: ' ref-1 ',
    ...o,
  });

  it.each(['customer_qr', 'pos'])(
    'a %s order is refused with 409 SELF_REPORT_NOT_AVAILABLE',
    async (orderSource) => {
      const err = await harness(order({ orderSource }), { payment: payments() })
        .service.createCustomerPayment('tok', dto())
        .catch((e) => e);
      expect(statusOf(err)).toBe(409);
      expect(codeOf(err)).toBe('SELF_REPORT_NOT_AVAILABLE');
    },
  );

  it('only UPI or bank transfer (stored as net_banking), case-insensitive', async () => {
    const cash = await harness(order(), { payment: payments() })
      .service.createCustomerPayment('tok', dto({ method: 'cash' }))
      .catch((e) => e);
    expect(messageOf(cash)).toBe('Payment method must be UPI or bank transfer');
    const table = payments();
    const res = await harness(order(), {
      payment: table,
    }).service.createCustomerPayment('tok', dto({ method: 'Bank_Transfer' }));
    expect(res.payment).toMatchObject({
      method: 'net_banking',
      gatewayTransactionId: 'ref-1',
      amount: 450,
      status: 'pending',
      idempotencyKey: 'self-report:o-1',
    });
    expect(res.status).toBe('pending_verification');
  });

  it('paid, cancelled or nothing due: 400 (CH-2b: refunded ones too)', async () => {
    const cases: Array<[Row, string]> = [
      [{ paymentStatus: 'paid' }, 'Order is already paid'],
      // CH-2b: the shared payable-status rule; only `paid` was refused.
      [{ paymentStatus: 'partially_refunded' }, 'Order is already paid'],
      [{ paymentStatus: 'refunded' }, 'Order is already paid'],
      [{ status: 'cancelled' }, 'Order has been cancelled'],
      [{ balanceDue: 0 }, 'Nothing is due on this order'],
    ];
    for (const [o, msg] of cases) {
      const err = await harness(order(o), { payment: payments() })
        .service.createCustomerPayment('tok', dto())
        .catch((e) => e);
      expect(messageOf(err)).toBe(msg);
    }
  });

  it('an amount more than 1 off the balance is refused; within 1 records the server balance', async () => {
    const off = await harness(order(), { payment: payments() })
      .service.createCustomerPayment('tok', dto({ amount: 451.01 }))
      .catch((e) => e);
    expect(messageOf(off)).toBe('Payment amount does not match the amount due');
    const table = payments();
    const ok = await harness(order(), {
      payment: table,
    }).service.createCustomerPayment(
      'tok',
      dto({ amount: 449, transactionReference: '   ' }),
    );
    expect(ok.payment).toMatchObject({
      amount: 450,
      gatewayTransactionId: null,
    });
  });

  it.each([
    // [currency, balance, accepted, refused]: 100 minor units of slack.
    ['INR', 450, 449, 448.99],
    ['JPY', 9800, 9700, 9699],
    ['KWD', 3.25, 3.15, 3.149],
  ])(
    'CH-2b: the %s slack is 100 minor units, not 1 major unit',
    async (currency, balanceDue, accepted, refused) => {
      const ok = await harness(order({ currency, balanceDue }), {
        payment: payments(),
      }).service.createCustomerPayment('tok', dto({ amount: accepted }));
      expect(ok.payment).toMatchObject({ amount: balanceDue, currency });
      const off = await harness(order({ currency, balanceDue }), {
        payment: payments(),
      })
        .service.createCustomerPayment('tok', dto({ amount: refused }))
        .catch((e) => e);
      expect(messageOf(off)).toBe(
        'Payment amount does not match the amount due',
      );
    },
  );

  it('CH-2b: a non-number amount is refused (NaN slipped past the old check)', async () => {
    const err = await harness(order(), { payment: payments() })
      .service.createCustomerPayment('tok', dto({ amount: Number.NaN }))
      .catch((e) => e);
    expect(messageOf(err)).toBe('Payment amount does not match the amount due');
  });

  it('an open report is updated in place; one processed meanwhile is a 409', async () => {
    const table = payments([
      {
        id: 'p-1',
        idempotencyKey: 'self-report:o-1',
        status: 'pending',
        deletedAt: null,
      },
    ]);
    const res = await harness(order(), {
      payment: table,
    }).service.createCustomerPayment('tok', dto());
    expect(res.payment).toMatchObject({ id: 'p-1', method: 'upi' });
    expect(table.create).not.toHaveBeenCalled();

    const raced = payments([
      {
        id: 'p-1',
        idempotencyKey: 'self-report:o-1',
        status: 'pending',
        deletedAt: null,
      },
    ]);
    raced.updateMany.mockResolvedValueOnce({ count: 0 });
    const err = await harness(order(), { payment: raced })
      .service.createCustomerPayment('tok', dto())
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
  });

  it('a confirmed report on the key is a 400; a soft-deleted one moves to the closed key', async () => {
    const confirmed = await harness(order(), {
      payment: payments([
        {
          id: 'p-1',
          idempotencyKey: 'self-report:o-1',
          status: 'completed',
          deletedAt: null,
        },
      ]),
    })
      .service.createCustomerPayment('tok', dto())
      .catch((e) => e);
    expect(messageOf(confirmed)).toBe(
      'A payment for this order has already been recorded',
    );

    const table = payments([
      {
        id: 'p-1',
        idempotencyKey: 'self-report:o-1',
        status: 'pending',
        deletedAt: new Date(),
      },
    ]);
    const res = await harness(order(), {
      payment: table,
    }).service.createCustomerPayment('tok', dto());
    expect(table.rows[0].idempotencyKey).not.toBe('self-report:o-1');
    expect(res.payment).toMatchObject({
      id: 'p-2',
      idempotencyKey: 'self-report:o-1',
    });
  });

  it('a lost create race reuses the winner; a non-unique error is rethrown', async () => {
    const p2002 = Object.assign(new Error('dup'), { code: 'P2002' });
    const table = payments([], { createError: p2002 });
    table.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'p-9',
        idempotencyKey: 'self-report:o-1',
        status: 'pending',
        deletedAt: null,
      })
      .mockResolvedValueOnce({ id: 'p-9', method: 'upi' });
    table.updateMany.mockResolvedValueOnce({ count: 1 });
    const res = await harness(order(), {
      payment: table,
    }).service.createCustomerPayment('tok', dto());
    expect(res.payment).toEqual({ id: 'p-9', method: 'upi' });

    const boom = new Error('db down');
    const err = await harness(order(), {
      payment: payments([], { createError: boom }),
    })
      .service.createCustomerPayment('tok', dto())
      .catch((e) => e);
    expect(err).toBe(boom);

    // P2002 but the holder vanished: the original error.
    const gone = payments([], { createError: p2002 });
    const err2 = await harness(order(), { payment: gone })
      .service.createCustomerPayment('tok', dto())
      .catch((e) => e);
    expect(err2).toBe(p2002);
  });

  it('a lost race against a soft-deleted holder asks the guest to retry (409)', async () => {
    const p2002 = Object.assign(new Error('dup'), { code: 'P2002' });
    const table = payments([], { createError: p2002 });
    table.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'p-9',
      idempotencyKey: 'self-report:o-1',
      status: 'pending',
      deletedAt: new Date(),
    });
    const err = await harness(order(), { payment: table })
      .service.createCustomerPayment('tok', dto())
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
    expect(messageOf(err)).toBe('Please try submitting your payment again.');
  });

  it('a socket emit failure does not fail the report', async () => {
    const res = await harness(order(), {
      payment: payments(),
      gateway: {
        emitOrderUpdated: () => {
          throw new Error('ws');
        },
      },
    }).service.createCustomerPayment('tok', dto());
    expect(res.status).toBe('pending_verification');
  });
});

describe('cancelByCustomer (characterisation)', () => {
  it('409 when cancelling is not wired', async () => {
    const err = await harness(order())
      .service.cancelByCustomer('tok')
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
  });
});

describe('publicSeller / publicInvoice (characterisation)', () => {
  const GSTIN = '27AAPFU0939F1ZV';

  it('GSTIN from Settings › Tax first, then businessInfo.gstin, then taxId; a PAN never', () => {
    expect(
      CustomerOrderService.publicSeller({
        settings: {
          tax: {
            registrationNumber: ` ${GSTIN.toLowerCase()} `,
            legalName: ' Cafe Pvt ',
          },
        },
        businessInfo: { gstin: 'junk' },
      }),
    ).toEqual({ legalName: 'Cafe Pvt', gstin: GSTIN, address: null });
    expect(
      CustomerOrderService.publicSeller({
        businessInfo: { gstin: 'x', taxId: GSTIN },
      }).gstin,
    ).toBe(GSTIN);
    expect(
      CustomerOrderService.publicSeller({
        businessInfo: { taxId: 'ABCDE1234F' },
      }).gstin,
    ).toBeNull();
    expect(CustomerOrderService.publicSeller({})).toEqual({
      legalName: null,
      gstin: null,
      address: null,
    });
  });

  it('address joins the non-empty parts; zip, else postalCode; all empty is null', () => {
    expect(
      CustomerOrderService.publicSeller({
        address: {
          street: '1 MG Rd',
          city: ' ',
          state: 'KA',
          postalCode: '560001',
        },
      }).address,
    ).toBe('1 MG Rd, KA, 560001');
    expect(
      CustomerOrderService.publicSeller({
        address: { city: 'Pune', zip: '411001', postalCode: 'x' },
      }).address,
    ).toBe('Pune, 411001');
    expect(
      CustomerOrderService.publicSeller({ address: { street: '', city: 3 } })
        .address,
    ).toBeNull();
  });

  it('invoice block only when numbered, dated and not an s.9(5) app order', () => {
    const invoicedAt = new Date('2026-10-01T10:00:00Z');
    const base = { invoiceNumber: 'INV/1', invoicedAt, suppliedAt: null };
    expect(
      CustomerOrderService.publicInvoice({ ...base, invoiceNumber: null }, {}),
    ).toBeNull();
    expect(
      CustomerOrderService.publicInvoice({ ...base, invoicedAt: null }, {}),
    ).toBeNull();
    expect(
      CustomerOrderService.publicInvoice(
        { ...base, taxRegime: 'ecom_9_5' },
        {},
      ),
    ).toBeNull();
    expect(
      CustomerOrderService.publicInvoice(
        {
          ...base,
          suppliedAt: new Date('2026-09-30T10:00:00Z'),
          taxRegime: 'regular',
        },
        { settings: { tax: { legalName: 'Cafe' } } },
      ),
    ).toEqual({
      number: 'INV/1',
      invoicedAt: invoicedAt.toISOString(),
      suppliedAt: '2026-09-30T10:00:00.000Z',
      legalName: 'Cafe',
      gstin: null,
      address: null,
    });
  });
});

describe('placeCustomerOrder lost race (characterisation)', () => {
  class Counters implements QrCounterStore {
    async get() {
      return 0;
    }
    async incr() {
      return 1;
    }
  }
  beforeEach(() => setQrCounterStoreForTests(new Counters()));
  afterEach(() => setQrCounterStoreForTests(null));

  function placeWorld(createError: unknown) {
    const table = {
      id: 't-1',
      businessId: 'r-1',
      tableNumber: '4',
      qrToken: null,
      status: 'occupied',
      qrPausedAt: null,
      updatedAt: new Date(),
      currentSession: { startedAt: new Date().toISOString() },
    };
    const emitOrderCreated = jest.fn();
    const prisma = withStaleCatalogReads({
      business: {
        findUnique: jest.fn(async () => ({
          id: 'r-1',
          status: 'active',
          name: 'Cafe',
          currency: 'INR',
          enabledFeatures: ['qr-ordering'],
          address: {},
          settings: { ordering: { selfOrderEnabled: true } },
        })),
      },
      table: {
        findUnique: jest.fn(async () => ({ ...table })),
        findFirst: jest.fn(async () => ({ ...table })),
      },
      order: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        findUnique: jest.fn(async () => null),
      },
      qrBlock: { findFirst: jest.fn(async () => null) },
      catalogHead: {
        findFirst: jest.fn(async () => ({
          categories: {
            items: [
              { id: 'm-1', name: 'Thali', price: 300, isAvailable: true },
            ],
          },
        })),
      },
      customer: {
        findFirst: jest.fn(async () => ({ id: 'c-1' })),
        findUnique: jest.fn(async () => ({ id: 'c-1' })),
        create: jest.fn(),
      },
      $transaction: async () => {
        throw createError;
      },
    });
    const service = new CustomerOrderService(
      prisma as never,
      { emitOrderCreated } as never,
      {} as never,
      {} as never,
      {} as never,
      { getTaxSettings: jest.fn(async () => null) } as never,
    );
    return { service, prisma, emitOrderCreated };
  }
  const body = {
    tableNumber: '4',
    customerName: 'Meera',
    customerPhone: '+919876543210',
    items: [{ menuItemId: 'm-1', quantity: 1, price: 300 }],
    idempotencyKey: 'key-abcdefgh',
  };

  it('a unique violation with no replay to find rethrows the original error', async () => {
    const p2002 = Object.assign(new Error('dup'), { code: 'P2002' });
    const { service, prisma, emitOrderCreated } = placeWorld(p2002);
    const err = await service
      .placeCustomerOrder('cafe', body as never, {
        id: 'device-000000000001',
        minted: false,
      })
      .catch((e) => e);
    expect(err).toBe(p2002);
    // Looked for a replay before the place and again after the race.
    expect(prisma.order.findUnique).toHaveBeenCalledTimes(2);
    expect(emitOrderCreated).not.toHaveBeenCalled();
  });
});
