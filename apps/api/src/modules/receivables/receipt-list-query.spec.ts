import { Prisma } from '@prisma/client';
import {
  receiptListWhere,
  receiptMethodMix,
  receiptMixWhere,
} from './receipt-list-query';

// UI-4c: the receipts list filters and the "How customers paid" mix.
describe('receipt list query', () => {
  const B = 'biz-1';
  const amount = { name: 'amount' } as never;

  it('always scopes to the business, with every filter', () => {
    expect(
      receiptListWhere(
        B,
        {
          customerId: 'c-1',
          method: 'upi',
          from: '2026-10-01',
          to: '2026-10-31',
          status: 'active',
        },
        amount,
      ),
    ).toEqual({
      businessId: B,
      customerId: 'c-1',
      method: 'upi',
      receivedOn: {
        gte: new Date('2026-10-01T00:00:00.000Z'),
        lte: new Date('2026-10-31T00:00:00.000Z'),
      },
      voidedAt: null,
    });
    expect(receiptListWhere(B, {}, amount)).toEqual({ businessId: B });
  });

  it('"advance left" wins over a status (a voided receipt has none)', () => {
    expect(
      receiptListWhere(B, { advance: true, status: 'voided' }, amount),
    ).toEqual({
      businessId: B,
      voidedAt: null,
      allocatedAmount: { lt: amount },
    });
    expect(receiptListWhere(B, { status: 'voided' }, amount)).toEqual({
      businessId: B,
      voidedAt: { not: null },
    });
  });

  it('the mix counts only receipts that stand; voided-only has none', () => {
    const where = receiptListWhere(B, { method: 'cash' }, amount);
    expect(receiptMixWhere(B, { method: 'cash' }, where)).toEqual({
      businessId: B,
      method: 'cash',
      voidedAt: null,
    });
    expect(
      receiptMixWhere(
        B,
        { status: 'voided' },
        receiptListWhere(B, { status: 'voided' }, amount),
      ),
    ).toEqual({ businessId: B, id: { in: [] } });
  });

  it('the mix is per currency, biggest first, exact to the paisa', () => {
    expect(
      receiptMethodMix([
        {
          method: 'cash',
          currency: 'INR',
          _sum: { amount: new Prisma.Decimal('1500.005') },
          _count: { _all: 1 },
        },
        {
          method: 'bank_transfer',
          currency: 'INR',
          _sum: { amount: new Prisma.Decimal('12000.5') },
          _count: { _all: 2 },
        },
        {
          method: 'upi',
          currency: 'AED',
          _sum: { amount: new Prisma.Decimal('99999') },
          _count: { _all: 1 },
        },
      ]),
    ).toEqual([
      { method: 'upi', currency: 'AED', count: 1, amount: '99999.00' },
      {
        method: 'bank_transfer',
        currency: 'INR',
        count: 2,
        amount: '12000.50',
      },
      { method: 'cash', currency: 'INR', count: 1, amount: '1500.01' },
    ]);
  });
});
