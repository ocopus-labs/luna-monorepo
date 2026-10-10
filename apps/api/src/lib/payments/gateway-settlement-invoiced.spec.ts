import { settleGatewayPayment } from './gateway-settlement.util';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';

/**
 * D10 / BE-FIN-20 on the gateway path (Razorpay, Stripe, Dodo): the capture
 * that makes an order fully paid stamps its invoice date in the same
 * transaction; a partial capture doesn't, and a replay never moves it.
 */

const order = () => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  invoiceNumber: null,
  invoicedAt: null,
  auditTrail: [],
  pricing: { subtotal: 100, taxAmount: 0, total: 100 },
});

const capture = (amount: number, key: string) => ({
  restaurantId: 'r-1',
  orderId: 'o-1',
  idempotencyKey: key,
  gateway: 'razorpay' as const,
  amount,
  currency: 'INR',
  method: 'upi',
  settledVia: 'webhook',
  performedBy: 'razorpay',
  paymentNumber: `PAY-${key}`,
});

describe('settleGatewayPayment stamps invoicedAt', () => {
  it('a partial capture leaves it empty; the capture that settles the order stamps it', async () => {
    const db = createFakeMoneyDb({ orders: [order()] });
    await settleGatewayPayment(db.client as never, capture(40, 'a'));
    expect(db.orders[0].invoicedAt ?? null).toBeNull();

    await settleGatewayPayment(db.client as never, capture(60, 'b'));
    expect(db.orders[0].paymentStatus).toBe('paid');
    expect(db.orders[0].invoicedAt).toBeInstanceOf(Date);
  });

  it('a replay of the settling capture does not move the date', async () => {
    const db = createFakeMoneyDb({ orders: [order()] });
    await settleGatewayPayment(db.client as never, capture(100, 'c'));
    const first = db.orders[0].invoicedAt as Date;
    expect(first).toBeInstanceOf(Date);

    const replay = await settleGatewayPayment(
      db.client as never,
      capture(100, 'c'),
    );
    expect(replay.kind).toBe('replay');
    expect(db.orders[0].invoicedAt).toBe(first);
  });
});

describe('settleGatewayPayment marks the sales rollup (BE-ANA-10)', () => {
  it('the settling capture appends the order’s days in its transaction', async () => {
    const db = createFakeMoneyDb({ orders: [order()] });
    await settleGatewayPayment(db.client as never, capture(100, 'm'));
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', 'o-1']),
    );
  });
});
