// BE-OO-06: the unpaid-order sweep picks only gateway-prepaid online orders
// waiting for the restaurant, untouched for 30 minutes, and treats a refusal
// under the lock (paid, accepted, touched, an attempt open) as "still alive".
// The lock-level rules are in order/order-customer-cancel.spec.ts.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { ConflictException, Logger } from '@nestjs/common';
import {
  isExpirableOnlineOrder,
  OnlineOrderExpiryService,
  unpaidOrderExpiresAt,
} from './online-order-expiry.service';

const NOW = new Date('2026-10-07T12:00:00Z');
const OLD = new Date('2026-10-07T11:00:00Z');

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderSource: 'online',
  status: 'pending_approval',
  paymentStatus: 'pending',
  customerInfo: { paymentMethod: 'razorpay', trackingToken: 't' },
  createdAt: OLD,
  updatedAt: OLD,
  ...overrides,
});

function harness(rows: ReturnType<typeof row>[], expire = jest.fn()) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const service = new OnlineOrderExpiryService(
    { order: { findMany } } as never,
    { expireUnpaidOrder: expire } as never,
  );
  return { service, findMany, expire };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('BE-OO-06: which orders expire', () => {
  it('gateway-prepaid online orders waiting for the restaurant', () => {
    for (const method of ['razorpay', 'stripe', 'dodo']) {
      expect(
        isExpirableOnlineOrder(
          row({ customerInfo: { paymentMethod: method } }),
        ),
      ).toBe(true);
    }
  });

  it('never cash, QR, accepted or paid orders', () => {
    expect(
      isExpirableOnlineOrder(row({ customerInfo: { paymentMethod: 'cash' } })),
    ).toBe(false);
    expect(isExpirableOnlineOrder(row({ orderSource: 'customer_qr' }))).toBe(
      false,
    );
    expect(
      isExpirableOnlineOrder(
        row({ orderSource: 'customer_qr', prepayRequired: false }),
      ),
    ).toBe(false);
    expect(isExpirableOnlineOrder(row({ status: 'active' }))).toBe(false);
    expect(isExpirableOnlineOrder(row({ paymentStatus: 'partial' }))).toBe(
      false,
    );
    expect(isExpirableOnlineOrder(row({ customerInfo: null }))).toBe(false);
  });

  it('expiresAt is 30 minutes after the last touch, null when it never expires', () => {
    expect(
      unpaidOrderExpiresAt(
        row({ updatedAt: new Date('2026-10-07T11:10:00Z') }),
      )?.toISOString(),
    ).toBe('2026-10-07T11:40:00.000Z');
    expect(
      unpaidOrderExpiresAt(row({ customerInfo: { paymentMethod: 'cash' } })),
    ).toBeNull();
    // BE-OO-30: the tracker shows the deadline on a prepay QR order.
    expect(
      unpaidOrderExpiresAt(
        row({
          orderSource: 'customer_qr',
          prepayRequired: true,
          customerInfo: {},
          updatedAt: new Date('2026-10-07T11:10:00Z'),
        }),
      )?.toISOString(),
    ).toBe('2026-10-07T11:40:00.000Z');
  });
});

describe('BE-OO-06: the sweep', () => {
  it('asks the database only for old, unpaid, pending online orders', async () => {
    const { service, findMany } = harness([]);
    await service.expireUnpaidOrders(NOW);
    const where = findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      status: 'pending_approval',
      paymentStatus: 'pending',
      deletedAt: null,
      updatedAt: { lt: new Date('2026-10-07T11:30:00Z') },
    });
    // The gateway filter is in the query, so stale cash orders that are never
    // accepted can't fill every batch ahead of the ones that expire.
    expect(where.OR).toEqual([
      ...['razorpay', 'stripe', 'dodo'].map((method) => ({
        orderSource: 'online',
        customerInfo: { path: ['paymentMethod'], equals: method },
      })),
      // BE-OO-30: QR orders that must be prepaid expire too.
      { orderSource: 'customer_qr', prepayRequired: true },
    ]);
  });

  it('BE-OO-30: expires an unpaid prepay-required QR order, never a plain QR one', async () => {
    const { service, expire } = harness([
      row({
        id: 'o-qr-prepay',
        orderSource: 'customer_qr',
        prepayRequired: true,
        customerInfo: {},
      }),
      row({
        id: 'o-qr',
        orderSource: 'customer_qr',
        prepayRequired: false,
        customerInfo: {},
      }),
    ]);
    const done = await service.expireUnpaidOrders(NOW);
    expect(done).toEqual(['o-qr-prepay']);
    expect(expire).toHaveBeenCalledWith(
      'r-1',
      'o-qr-prepay',
      new Date('2026-10-07T11:30:00Z'),
    );
  });

  it('expires gateway orders with the cutoff and skips cash ones', async () => {
    const { service, expire } = harness([
      row({ id: 'o-gw' }),
      row({ id: 'o-cash', customerInfo: { paymentMethod: 'cash' } }),
    ]);
    const done = await service.expireUnpaidOrders(NOW);
    expect(done).toEqual(['o-gw']);
    expect(expire).toHaveBeenCalledTimes(1);
    expect(expire).toHaveBeenCalledWith(
      'r-1',
      'o-gw',
      new Date('2026-10-07T11:30:00Z'),
    );
  });

  it('a refusal under the lock is not an error and the sweep carries on', async () => {
    const expire = jest
      .fn()
      .mockRejectedValueOnce(
        new ConflictException({ code: 'ORDER_NOT_CANCELLABLE' }),
      )
      .mockResolvedValueOnce(undefined);
    const { service } = harness(
      [row({ id: 'o-1' }), row({ id: 'o-2' })],
      expire,
    );
    const done = await service.expireUnpaidOrders(NOW);
    expect(done).toEqual(['o-2']);
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it('is idempotent: a second sweep finds nothing left to expire', async () => {
    const first = harness([row()]);
    expect(await first.service.expireUnpaidOrders(NOW)).toEqual(['o-1']);
    const second = harness([]);
    expect(await second.service.expireUnpaidOrders(NOW)).toEqual([]);
  });
});
