import { describe, expect, it } from 'vitest';
import {
  instantSaleSettle,
  offlineSaleTenders,
  saleChangeMinor,
  saleTenderProblems,
  type SaleTenderDraft,
} from '../src';

const cash = (amount: bigint, received?: bigint): SaleTenderDraft => ({
  method: 'cash',
  amountMinor: amount,
  cashReceivedMinor: received ?? null,
});

describe('saleTenderProblems (ORD-3b)', () => {
  it('one cash tender for the whole bill is fine, with change', () => {
    expect(saleTenderProblems([cash(24150n, 30000n)], 24150n, 'online')).toEqual([]);
  });

  it('a zero bill needs no tender; a priced bill does', () => {
    expect(saleTenderProblems([], 0n, 'online')).toEqual([]);
    expect(saleTenderProblems([], 100n, 'online')).toEqual([{ kind: 'empty' }]);
  });

  it('the tenders must add up to the total exactly', () => {
    expect(saleTenderProblems([cash(100n), cash(50n)], 200n, 'online')).toEqual([
      { kind: 'sum', differenceMinor: 50n },
    ]);
    expect(saleTenderProblems([cash(300n)], 200n, 'online')).toEqual([
      { kind: 'sum', differenceMinor: -100n },
    ]);
  });

  it('cash handed over short of its part is refused', () => {
    expect(saleTenderProblems([cash(200n, 150n)], 200n, 'online')).toContainEqual({
      kind: 'cash-short',
      index: 0,
    });
  });

  it('no more than 8 tenders', () => {
    const rows = Array.from({ length: 9 }, () => cash(100n));
    expect(saleTenderProblems(rows, 900n, 'online')).toContainEqual({ kind: 'too-many' });
  });

  it('a zero part is refused', () => {
    expect(saleTenderProblems([cash(0n), cash(200n)], 200n, 'online')).toContainEqual({
      kind: 'amount',
      index: 0,
    });
  });

  it('online a card needs its slip reference; offline its last 4 + approval code', () => {
    const card: SaleTenderDraft = { method: 'card', amountMinor: 200n, reference: '' };
    expect(saleTenderProblems([card], 200n, 'online')).toContainEqual({
      kind: 'card-reference',
      index: 0,
    });
    expect(saleTenderProblems([card], 200n, 'offline')).toContainEqual({
      kind: 'card-details',
      index: 0,
    });
    expect(
      saleTenderProblems(
        [{ ...card, cardLast4: '4242', approvalCode: 'AB12CD' }],
        200n,
        'offline',
      ),
    ).toEqual([]);
  });

  it('offline a typed UPI reference must be 4 or 12 digits', () => {
    const upi: SaleTenderDraft = { method: 'upi', amountMinor: 200n, upiReference: '12' };
    expect(saleTenderProblems([upi], 200n, 'offline')).toContainEqual({
      kind: 'upi-reference',
      index: 0,
    });
    expect(saleTenderProblems([{ ...upi, upiReference: '' }], 200n, 'offline')).toEqual([]);
  });
});

describe('saleChangeMinor', () => {
  it('sums the change over the cash tenders only', () => {
    expect(
      saleChangeMinor([
        cash(10000n, 20000n),
        cash(5000n, 5000n),
        { method: 'upi', amountMinor: 100n },
      ]),
    ).toBe(10000n);
  });
});

describe('instantSaleSettle / offlineSaleTenders', () => {
  it('sends API amounts; cash keeps what was handed over, the tip rides beside', () => {
    expect(
      instantSaleSettle(
        [
          cash(24150n, 30000n),
          { method: 'card', amountMinor: 10000n, tipMinor: 2000n, reference: ' 778899 ' },
        ],
        'INR',
        { lateCash: true },
      ),
    ).toEqual({
      lateCash: true,
      payments: [
        { method: 'cash', amount: 241.5, cashReceived: 300 },
        { method: 'card', amount: 100, tipAmount: 20, transactionReference: '778899' },
      ],
    });
  });

  it('online never carries the offline-only card/UPI fields', () => {
    const [p] = instantSaleSettle(
      [{ method: 'card', amountMinor: 100n, reference: 'x', cardLast4: '4242' }],
      'INR',
    ).payments;
    expect(p).not.toHaveProperty('cardLast4');
  });

  it('offline carries the OFF-06 fields and no free text', () => {
    expect(
      offlineSaleTenders(
        [
          cash(5000n, 10000n),
          {
            method: 'card',
            amountMinor: 2500n,
            cardLast4: '4242',
            approvalCode: 'AB12',
            reference: 'ignored',
          },
          { method: 'upi', amountMinor: 2500n, upiReference: '1234' },
        ],
        'INR',
      ),
    ).toEqual([
      { method: 'cash', amount: 50, cashReceived: 100 },
      { method: 'card', amount: 25, cardLast4: '4242', approvalCode: 'AB12' },
      { method: 'upi', amount: 25, upiReference: '1234' },
    ]);
  });
});
