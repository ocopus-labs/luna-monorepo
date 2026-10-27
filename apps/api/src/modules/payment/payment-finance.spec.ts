// Finance reads on payments (finance-brief phase A): the cash-basis summary
// (BE-FIN-10, D2), list ranges in the business timezone (BE-FIN-05), refund
// figures per row (BE-FIN-25), the STAFF own-shift scope (BE-FIN-04, D12)
// and the export limit (BE-FIN-16), on the in-memory money db.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  ...jest.requireActual('src/lib/common/utils/finance-range.util'),
  ...jest.requireActual('src/lib/common/utils/date.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { PaymentService } from './payment.service';
import { foldPaymentSummary } from './payment-summary';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const IST_BIZ = { id: 'r-1', timezone: 'Asia/Kolkata', currency: 'INR' };

const pay = (
  id: string,
  createdAt: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  businessId: 'r-1',
  orderId: `o-${id}`,
  orderNumber: `ORD-${id}`,
  paymentNumber: `PAY-${id}`,
  amount: 100,
  currency: 'INR',
  method: 'cash',
  status: 'completed',
  customerInfo: { name: 'Rohit Kushwaha', phone: '9999999999' },
  createdAt: new Date(createdAt),
  ...extra,
});

const refund = (
  id: string,
  paymentId: string,
  refundedAt: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  paymentId,
  businessId: 'r-1',
  amount: 30,
  reason: '',
  method: 'cash',
  refundedBy: 'u-mgr',
  status: 'completed',
  refundedAt: new Date(refundedAt),
  ...extra,
});

function serviceFor(db: FakeMoneyDb) {
  return new PaymentService(db.client, {} as never, {} as never);
}

describe('getPaymentSummary — cash basis (BE-FIN-10, D2)', () => {
  const seed = () =>
    createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [pay('sale', '2026-10-04T13:00:00+05:30')],
      refunds: [refund('rf', 'sale', '2026-10-05T11:00:00+05:30')],
    });

  it('a refund made today of yesterday’s sale counts today, not on the sale day', async () => {
    const db = seed();
    const service = serviceFor(db);

    const oct4 = (
      await service.getPaymentSummary('r-1', {
        from: '2026-10-04',
        to: '2026-10-04',
      })
    ).summary;
    expect(oct4).toMatchObject({
      grossAmount: 100,
      refundedAmount: 0,
      netAmount: 100,
      settledCount: 1,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    });

    const oct5 = (
      await service.getPaymentSummary('r-1', {
        from: '2026-10-05',
        to: '2026-10-05',
      })
    ).summary;
    expect(oct5).toMatchObject({
      grossAmount: 0,
      refundedAmount: 30,
      netAmount: -30,
      settledCount: 0,
      refundCount: 1,
    });
    expect(oct5.byMethod.cash).toMatchObject({
      gross: 0,
      refunds: 30,
      net: -30,
    });
  });

  it('a partly refunded sale still counts in full on its own day', async () => {
    const db = seed();
    db.payments[0].status = 'partially_refunded';
    const { summary } = await serviceFor(db).getPaymentSummary('r-1', {
      from: '2026-10-04',
      to: '2026-10-05',
    });
    expect(summary).toMatchObject({
      grossAmount: 100,
      refundedAmount: 30,
      netAmount: 70,
    });
  });

  it('the end day is whole and the zone is the business’s (23:30 IST in, 00:15 next day out)', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('late', '2026-10-05T23:30:00+05:30'),
        pay('next', '2026-10-06T00:15:00+05:30', { amount: 50 }),
      ],
    });
    const { summary } = await serviceFor(db).getPaymentSummary('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(summary.grossAmount).toBe(100);
    expect(summary.from).toBe('2026-10-05');
    expect(summary.to).toBe('2026-10-05');
  });

  it('keeps pending self-reports out of gross and counts failed separately', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('ok', '2026-10-05T10:00:00+05:30', { method: 'upi' }),
        pay('self', '2026-10-05T10:05:00+05:30', {
          status: 'pending',
          method: 'upi',
          amount: 600,
          idempotencyKey: 'self-report:o-self',
        }),
        pay('fail', '2026-10-05T10:10:00+05:30', {
          status: 'failed',
          method: 'card',
        }),
      ],
    });
    const { summary } = await serviceFor(db).getPaymentSummary('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(summary).toMatchObject({
      grossAmount: 100,
      pendingSelfReportAmount: 600,
      pendingSelfReportCount: 1,
      failedCount: 1,
      settledCount: 1,
      // Aliases for one release.
      totalAmount: 100,
      totalPayments: 1,
      pendingAmount: 600,
    });
    // Every ORDER_PAYMENT_METHODS row, including AG-02 `aggregator`, ORD-5 `return_credit` and RX-48 `store_credit` / `gift_voucher` (always 0: not money).
    expect(Object.keys(summary.byMethod)).toHaveLength(13);
  });

  it('counts only payments in the business currency (no INR + USD sums)', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('inr', '2026-10-05T10:00:00+05:30', { amount: 10_000 }),
        pay('usd', '2026-10-05T11:00:00+05:30', {
          amount: 50,
          currency: 'USD',
        }),
      ],
      refunds: [
        refund('rf-usd', 'usd', '2026-10-05T12:00:00+05:30', { amount: 5 }),
      ],
    });
    const { summary } = await serviceFor(db).getPaymentSummary('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(summary).toMatchObject({
      currency: 'INR',
      grossAmount: 10_000,
      refundedAmount: 0,
      settledCount: 1,
    });
  });

  it('pending gateway refunds are as of now, whatever day they started', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [pay('old', '2026-10-01T10:00:00+05:30')],
      refunds: [
        refund('rf-p', 'old', '2026-10-01T12:00:00+05:30', {
          amount: 40,
          status: 'pending',
        }),
      ],
    });
    const { summary } = await serviceFor(db).getPaymentSummary('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(summary.pendingRefundAmount).toBe(40);
  });

  it('60 payments across pages give one summary (it is not a page total)', async () => {
    const payments = Array.from({ length: 60 }, (_, i) =>
      pay(`p${i}`, '2026-10-05T12:00:00+05:30', { amount: 10.1 }),
    );
    const db = createFakeMoneyDb({ restaurants: [IST_BIZ], payments });
    const service = serviceFor(db);
    const { summary } = await service.getPaymentSummary('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(summary.grossAmount).toBe(606);
    expect(summary.settledCount).toBe(60);
  });

  it('rejects a reversed range with FINANCE_RANGE_INVALID', async () => {
    const db = createFakeMoneyDb({ restaurants: [IST_BIZ] });
    await expect(
      serviceFor(db).getPaymentSummary('r-1', {
        from: '2026-10-06',
        to: '2026-10-05',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINANCE_RANGE_INVALID' }),
    });
  });

  it('foldPaymentSummary sums in minor units (no float drift)', () => {
    const s = foldPaymentSummary({
      from: 'a',
      to: 'b',
      timeZone: 'UTC',
      currency: 'INR',
      asOf: 'now',
      payments: [
        { method: 'cash', status: 'completed', count: 1, amountMinor: 10 },
        { method: 'cash', status: 'completed', count: 1, amountMinor: 20 },
      ],
      refunds: [],
      selfReport: { count: 0, amountMinor: 0 },
      pendingRefundMinor: 0,
    });
    expect(s.grossAmount).toBe(0.3);
  });
});

describe('getPayments (BE-FIN-04/-05/-25)', () => {
  it('filters by an inclusive business-timezone range and returns tab counts', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('a', '2026-10-05T23:30:00+05:30'),
        pay('b', '2026-10-05T09:00:00+05:30', { status: 'refunded' }),
        pay('c', '2026-10-06T00:15:00+05:30'),
      ],
    });
    const res = await serviceFor(db).getPayments('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
      status: 'completed',
    });
    expect(res.payments.map((p) => p.id)).toEqual(['a']);
    expect(res.total).toBe(1);
    expect(res.counts).toMatchObject({ all: 2, completed: 1, refunded: 1 });
    expect(res.currency).toBe('INR');
  });

  it('carries refund figures per row; a pending gateway refund makes it unrefundable (D4)', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('part', '2026-10-05T10:00:00+05:30', {
          status: 'partially_refunded',
          amount: 1200,
        }),
        pay('pend', '2026-10-05T11:00:00+05:30', { amount: 500 }),
      ],
      refunds: [
        refund('r1', 'part', '2026-10-05T12:00:00+05:30', { amount: 300 }),
        refund('r2', 'pend', '2026-10-05T12:00:00+05:30', {
          amount: 100,
          status: 'pending',
        }),
      ],
    });
    const { payments } = await serviceFor(db).getPayments('r-1', {});
    const byId = Object.fromEntries(payments.map((p) => [p.id, p]));
    expect(byId.part).toMatchObject({
      refundedAmount: 300,
      pendingRefundAmount: 0,
      refundableAmount: 900,
    });
    expect(byId.pend).toMatchObject({
      refundedAmount: 0,
      pendingRefundAmount: 100,
      refundableAmount: 0,
    });
    // Full names for MANAGER+; no phone in the row.
    expect(byId.part.customerName).toBe('Rohit Kushwaha');
    expect(JSON.stringify(byId.part)).not.toContain('9999999999');
  });

  it('own_shift: only the caller’s payments since clock-in, customers masked', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('mine', '2026-10-08T10:00:00+05:30', {
          processedBy: 'u-staff',
          gatewayPaymentId: 'pay_123',
          receipt: { transactionReference: 'UTR 4021 8876' },
        }),
        pay('before', '2026-10-08T08:00:00+05:30', { processedBy: 'u-staff' }),
        pay('theirs', '2026-10-08T10:30:00+05:30', { processedBy: 'u-other' }),
      ],
    });
    db.client.staffShift = {
      findFirst: jest.fn().mockResolvedValue({
        clockInAt: new Date('2026-10-08T09:02:00+05:30'),
      }),
    };
    const res = await serviceFor(db).getPayments('r-1', {
      scope: 'own_shift',
      actorId: 'u-staff',
      // A range sent alongside the scope is ignored.
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(res.payments.map((p) => p.id)).toEqual(['mine']);
    expect(res.payments[0].customerName).toBe('R. K.');
    expect(res.payments[0].gatewayPaymentId).toBeNull();
    expect(res.payments[0].transactionReference).toBeNull();
    for (const key of ['customerInfo', 'receipt', 'idempotencyKey']) {
      expect(res.payments[0]).not.toHaveProperty(key);
    }
    expect(res).toMatchObject({
      scope: 'own_shift',
      window: { source: 'shift', end: null },
    });
    expect(db.client.staffShift.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'r-1', userId: 'u-staff', status: 'active' },
      }),
    );
  });

  it('own_shift without a clock-in falls back to the business day', async () => {
    const db = createFakeMoneyDb({ restaurants: [IST_BIZ], payments: [] });
    db.client.staffShift = { findFirst: jest.fn().mockResolvedValue(null) };
    const res = await serviceFor(db).getPayments('r-1', {
      scope: 'own_shift',
      actorId: 'u-staff',
    });
    expect(res.window?.source).toBe('business_day');
    expect(res.window?.end).toBeInstanceOf(Date);
  });
});

describe('exportPayments (BE-FIN-16)', () => {
  it('returns every row with refunded and net amounts', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      orders: [{ id: 'o-a', businessId: 'r-1', orderType: 'dine_in' }],
      payments: [
        pay('a', '2026-10-05T10:00:00+05:30', {
          amount: 1200,
          status: 'partially_refunded',
        }),
      ],
      refunds: [
        refund('r1', 'a', '2026-10-05T11:00:00+05:30', { amount: 300 }),
      ],
    });
    // The fake's findMany has no cursor/select support; the service pages
    // until a short page, which a one-row fixture is.
    const { rows, range } = await serviceFor(db).exportPayments('r-1', {
      from: '2026-10-05',
      to: '2026-10-05',
    });
    expect(range?.from).toBe('2026-10-05');
    expect(rows).toEqual([
      expect.objectContaining({
        paymentNumber: 'PAY-a',
        amount: 1200,
        refundedAmount: 300,
        netAmount: 900,
        currency: 'INR',
      }),
    ]);
  });

  it('a row that took no money (failed, pending, cancelled) has Net 0', async () => {
    const db = createFakeMoneyDb({
      restaurants: [IST_BIZ],
      payments: [
        pay('fail', '2026-10-05T10:00:00+05:30', {
          status: 'failed',
          amount: 1200,
        }),
        pay('self', '2026-10-05T10:05:00+05:30', {
          status: 'pending',
          amount: 600,
        }),
        pay('gone', '2026-10-05T10:10:00+05:30', {
          status: 'cancelled',
          amount: 300,
        }),
        pay('back', '2026-10-05T10:15:00+05:30', {
          status: 'refunded',
          amount: 500,
        }),
      ],
      refunds: [
        refund('rb', 'back', '2026-10-05T11:00:00+05:30', { amount: 500 }),
      ],
    });
    const { rows } = await serviceFor(db).exportPayments('r-1', {});
    const net = Object.fromEntries(
      rows.map((r) => [r.paymentNumber, r.netAmount]),
    );
    expect(net).toEqual({
      'PAY-fail': 0,
      'PAY-self': 0,
      'PAY-gone': 0,
      'PAY-back': 0,
    });
    expect(rows.find((r) => r.paymentNumber === 'PAY-back')).toMatchObject({
      amount: 500,
      refundedAmount: 500,
    });
  });

  it('refuses more than the row limit with 413 EXPORT_TOO_LARGE', async () => {
    const db = createFakeMoneyDb({ restaurants: [IST_BIZ] });
    db.client.payment.count = jest.fn().mockResolvedValue(50_001);
    await expect(
      serviceFor(db).exportPayments('r-1', {}),
    ).rejects.toMatchObject({
      status: 413,
      response: expect.objectContaining({ code: 'EXPORT_TOO_LARGE' }),
    });
  });
});

describe('payment detail reads (PII)', () => {
  const seed = () =>
    createFakeMoneyDb({
      restaurants: [IST_BIZ],
      orders: [{ id: 'o-a', businessId: 'r-1' }],
      payments: [pay('a', '2026-10-05T10:00:00+05:30')],
    });

  it('STAFF-level reads get the customer name only, never phone or email', async () => {
    const db = seed();
    const { payment } = await serviceFor(db).getPaymentById('r-1', 'a');
    expect(payment.customerInfo).toEqual({ name: 'Rohit Kushwaha' });
    const byOrder = await serviceFor(db).getPaymentsByOrder('r-1', 'o-a');
    expect(byOrder.payments[0].customerInfo).toEqual({
      name: 'Rohit Kushwaha',
    });
  });

  it('revenue roles get the contact details', async () => {
    const db = seed();
    const { payment } = await serviceFor(db).getPaymentById('r-1', 'a', {
      revealContact: true,
    });
    expect(payment.customerInfo).toMatchObject({ phone: '9999999999' });
  });
});

describe('maskName', () => {
  it.each([
    ['Rohit Kushwaha', 'R. K.'],
    ['  asha ', 'A.'],
    ['', null],
    [undefined, null],
  ])('%s → %s', (input, out) => {
    expect(PaymentService.maskName(input)).toBe(out);
  });
});

describe('QA P0-5: tips in the payment summary', () => {
  it('tips are summed per method and in total, never in gross or net', () => {
    const s = foldPaymentSummary({
      from: '2026-10-20',
      to: '2026-10-20',
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      asOf: '2026-10-20T18:00:00.000Z',
      payments: [
        {
          method: 'card',
          status: 'completed',
          count: 2,
          amountMinor: 50000,
          tipsMinor: 4000,
        },
        {
          method: 'cash',
          status: 'completed',
          count: 1,
          amountMinor: 30000,
          tipsMinor: 1000,
        },
        { method: 'upi', status: 'completed', count: 1, amountMinor: 20000 },
        // A failed attempt took no money and no tip.
        {
          method: 'card',
          status: 'failed',
          count: 1,
          amountMinor: 10000,
          tipsMinor: 500,
        },
      ],
      refunds: [],
      selfReport: { count: 0, amountMinor: 0 },
      pendingRefundMinor: 0,
    });
    expect(s.grossAmount).toBe(1000);
    expect(s.netAmount).toBe(1000);
    expect(s.tipsAmount).toBe(50);
    expect(s.byMethod.card).toMatchObject({ gross: 500, tips: 40 });
    expect(s.byMethod.cash).toMatchObject({ gross: 300, tips: 10 });
    expect(s.byMethod.upi).toMatchObject({ gross: 200, tips: 0 });
  });
});
