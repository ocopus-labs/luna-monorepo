// Load the real PaymentService against the in-memory money db (same harness
// as payment-loyalty-settle.spec.ts).
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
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
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
  AuditLogService: class AuditLogService {},
}));

import { priceOrder } from '@ocopus/domain';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { buildOrderReceipt } from 'src/modules/order/order-receipt';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * QA P2-1 split bill: each guest's share is a payment on the same order
 * (never a new order), worked out on the server under the order lock. The
 * order's pricing, GST and invoice stay exactly as for one payment; the
 * payment that settles it issues the invoice once.
 */

const LINES = [
  { id: 'l1', name: 'Paneer Tikka', quantity: 1, totalPrice: 285, taxRate: 5 },
  { id: 'l2', name: 'Butter Naan', quantity: 3, totalPrice: 195, taxRate: 5 },
  { id: 'l3', name: 'Masala Chai', quantity: 2, totalPrice: 98, taxRate: 5 },
];
const PRICING = priceOrder({
  lines: LINES.map((l) => ({
    id: l.id,
    name: l.name,
    amount: l.totalPrice,
    taxRate: l.taxRate,
  })),
  serviceChargeRate: 10,
  orderType: 'dine_in',
  tax: { mode: 'regime', regime: 'gst_india', regionCode: 'MH' },
});

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderType: 'dine_in',
  customerId: null,
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: PRICING.total,
  invoiceNumber: null,
  items: LINES.map((l) => ({ ...l, status: 'pending' })),
  pricing: PRICING,
  ...over,
});

function setup(o = order()) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [o],
    restaurants: [
      {
        id: 'r-1',
        settings: {
          tax: { enabled: true, regime: 'gst_india', invoicePrefix: 'INV' },
        },
      },
    ],
  });
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    new CashDrawerService(db.client),
    undefined,
    undefined,
    undefined,
    undefined,
    { earnOnCompletionTx: jest.fn() } as never,
  );
  return { db, service };
}

const card = (amount: number, key: string, split?: object) => ({
  orderId: 'o-1',
  amount,
  method: 'card' as const,
  idempotencyKey: key,
  ...(split && { split }),
});

const r2 = (n: number) => Math.round(n * 100) / 100;

type StoredSplit = {
  taxLines: { name: string; amount: number }[];
};

describe('split bill (QA P2-1)', () => {
  it('equal 3 ways: three payments on the one order, the last settles it and issues the invoice once', async () => {
    const { db, service } = setup();
    const split = { mode: 'equal', parts: 3 };
    const totals: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const preview = await service.previewSplit('r-1', {
        orderId: 'o-1',
        split,
      });
      expect(preview.refusal).toBeNull();
      expect(preview.share).toMatchObject({ part: i, parts: 3 });
      const r = await service.createPayment(
        'r-1',
        'staff-1',
        card(preview.share!.total, `k-${i}`, split) as never,
      );
      totals.push(preview.share!.total);
      expect(r.orderPaymentStatus).toBe(i === 3 ? 'paid' : 'partial');
    }
    // One order, three payments, each with its own share on its receipt.
    expect(db.orders).toHaveLength(1);
    expect(db.payments).toHaveLength(3);
    expect(r2(totals.reduce((s, t) => s + t, 0))).toBe(PRICING.total);
    const shares = db.payments.map(
      (p) => (p.receipt as { split: StoredSplit }).split,
    );
    for (const head of ['CGST', 'SGST']) {
      const paid = r2(
        shares.reduce(
          (s, sh) =>
            s + (sh.taxLines.find((t) => t.name === head)?.amount ?? 0),
          0,
        ),
      );
      expect(paid).toBe(PRICING.taxBreakdown!.componentTotals[head]);
    }
    // The order's own figures are untouched; the invoice was issued once.
    const o = db.orders[0]!;
    expect(o.pricing).toEqual(PRICING);
    expect(o.paymentStatus).toBe('paid');
    expect(Number(o.balanceDue)).toBe(0);
    expect(o.invoiceNumber).toBeTruthy();
  });

  it('refuses an amount that is not the share, saying what the share is', async () => {
    const { db, service } = setup();
    const split = { mode: 'equal', parts: 2 };
    const preview = await service.previewSplit('r-1', {
      orderId: 'o-1',
      split,
    });
    await expect(
      service.createPayment(
        'r-1',
        'staff-1',
        card(r2(preview.share!.total - 1), 'k-bad', split) as never,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SPLIT_BALANCE_MISMATCH',
        details: { expected: preview.share!.total },
      },
    });
    expect(db.payments).toHaveLength(0);
  });

  it('by item: each guest pays for their lines; the receipt carries the share', async () => {
    const { db, service } = setup();
    const a = await service.previewSplit('r-1', {
      orderId: 'o-1',
      split: { mode: 'items', lines: [{ lineId: 'l1', quantity: 1 }] },
    });
    await service.createPayment(
      'r-1',
      'staff-1',
      card(a.share!.total, 'k-a', {
        mode: 'items',
        lines: [{ lineId: 'l1', quantity: 1 }],
      }) as never,
    );
    // Paying the same line again is refused.
    await expect(
      service.createPayment(
        'r-1',
        'staff-1',
        card(a.share!.total, 'k-again', {
          mode: 'items',
          lines: [{ lineId: 'l1', quantity: 1 }],
        }) as never,
      ),
    ).rejects.toMatchObject({ response: { code: 'SPLIT_LINES_INVALID' } });

    const rest = {
      mode: 'items',
      lines: [
        { lineId: 'l2', quantity: 3 },
        { lineId: 'l3', quantity: 2 },
      ],
    };
    const b = await service.previewSplit('r-1', {
      orderId: 'o-1',
      split: rest,
    });
    expect(b.share!.final).toBe(true);
    const r = await service.createPayment(
      'r-1',
      'staff-1',
      card(b.share!.total, 'k-b', rest) as never,
    );
    expect(r.orderPaymentStatus).toBe('paid');

    // The per-order receipt lists both payments, each with its own share.
    const receipt = buildOrderReceipt(
      db.orders[0] as never,
      db.payments as never,
      { name: 'Spice Route' },
    );
    expect(receipt.payments).toHaveLength(2);
    expect(receipt.payments[0]!.split?.lines).toEqual([
      { lineId: 'l1', name: 'Paneer Tikka', quantity: 1, amount: 285 },
    ]);
    expect(receipt.payments[1]!.split?.final).toBe(true);
    expect(receipt.pricing.total).toBe(PRICING.total);
  });

  it('a plain part payment first: the bill can no longer be split', async () => {
    const { service } = setup();
    await service.createPayment(
      'r-1',
      'staff-1',
      card(100, 'k-plain') as never,
    );
    const preview = await service.previewSplit('r-1', {
      orderId: 'o-1',
      split: { mode: 'equal', parts: 2 },
    });
    expect(preview.refusal).toBe('SPLIT_NOT_AVAILABLE');
    expect(preview.state.blocked).toBe(true);
    await expect(
      service.createPayment(
        'r-1',
        'staff-1',
        card(50, 'k-split', { mode: 'equal', parts: 2 }) as never,
      ),
    ).rejects.toMatchObject({ response: { code: 'SPLIT_NOT_AVAILABLE' } });
  });

  it('a fully refunded share is owed again: the split restarts from it', async () => {
    const { db, service } = setup();
    const split = { mode: 'equal', parts: 2 };
    const first = await service.previewSplit('r-1', { orderId: 'o-1', split });
    await service.createPayment(
      'r-1',
      'staff-1',
      card(first.share!.total, 'k-r1', split) as never,
    );
    // The refund put the money back on the bill (as processRefund does).
    db.payments[0]!.status = 'refunded';
    db.orders[0]!.balanceDue = PRICING.total;
    db.orders[0]!.paymentStatus = 'pending';
    for (const k of ['k-r2', 'k-r3']) {
      const p = await service.previewSplit('r-1', { orderId: 'o-1', split });
      expect(p.refusal).toBeNull();
      await service.createPayment(
        'r-1',
        'staff-1',
        card(p.share!.total, k, split) as never,
      );
    }
    expect(db.orders[0]!.paymentStatus).toBe('paid');
  });

  it('a payment without a split works exactly as before', async () => {
    const { db, service } = setup();
    const r = await service.createPayment(
      'r-1',
      'staff-1',
      card(PRICING.total, 'k-whole') as never,
    );
    expect(r.orderPaymentStatus).toBe('paid');
    expect(
      (db.payments[0]!.receipt as Record<string, unknown>).split,
    ).toBeUndefined();
    expect(db.orders[0]!.pricing).toEqual(PRICING);
  });
});
