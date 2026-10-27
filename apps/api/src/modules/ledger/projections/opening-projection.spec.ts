import { Prisma } from '@prisma/client';
import { totals } from '../journal-math';
import {
  openingBalancingAmount,
  openingLines,
  projectOpening,
  type OpeningSnapshot,
} from './opening-projection';

const D = (v: number | string) => new Prisma.Decimal(v);
const CTX = { currency: 'INR' };

function snap(over: Partial<OpeningSnapshot> = {}): OpeningSnapshot {
  const base = {
    id: 'op-1',
    status: 'posted',
    currency: 'INR',
    goLiveDate: new Date('2026-04-01T00:00:00.000Z'),
    cash: D('25000'),
    bank: D('-10000'),
    capital: D('100000'),
    balancingTo: 'retained_earnings',
    stockSuspense: D('300000'),
    openingAdjustment: D('80000'),
    balancingAmount: D(0),
    debtors: [
      { customerId: 'c-1', amount: D('12000') },
      { customerId: 'c-2', amount: D('3000.50') },
    ],
    ...over,
  };
  return {
    ...base,
    balancingAmount: over.balancingAmount ?? openingBalancingAmount(base),
  };
}

describe('opening balances projection (RX-45)', () => {
  it('one entry dated the go-live date that balances: debtors per customer, suspense and adjustment cleared', () => {
    const [e] = projectOpening(snap(), CTX);
    expect(e.sourceType).toBe('opening_balance');
    expect(e.documentDate).toBe('2026-04-01');
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    const line = (code: string, party?: string) =>
      e.lines.find(
        (l) => l.account.code === code && (party ? l.partyId === party : true),
      )!;
    expect(line('cash').debit.toFixed(2)).toBe('25000.00');
    expect(line('bank').credit.toFixed(2)).toBe('10000.00');
    expect(line('debtors', 'c-1').debit.toFixed(2)).toBe('12000.00');
    expect(line('debtors', 'c-2').partyType).toBe('customer');
    expect(line('stock_adj.unsourced').debit.toFixed(2)).toBe('300000.00');
    expect(line('opening_balance').credit.toFixed(2)).toBe('80000.00');
    expect(line('capital').credit.toFixed(2)).toBe('100000.00');
    // 25000 − 10000 + 15000.50 + 300000 − 80000 − 100000 = 150000.50
    expect(line('retained_earnings').credit.toFixed(2)).toBe('150000.50');
    // Stock in hand itself is never posted by the opening.
    expect(e.lines.some((l) => l.account.code === 'inventory')).toBe(false);
  });

  it('balances for random figures; a negative balancing figure is a debit (losses brought forward)', () => {
    let s = 7;
    const next = () => (s = (s * 48271) % 2147483647);
    for (let i = 0; i < 200; i++) {
      const debtors = Array.from({ length: next() % 6 }, (_, k) => ({
        customerId: `c-${k}`,
        amount: D((next() % 10_000_00) / 100 + 0.01),
      }));
      const base = snap({
        cash: D((next() % 1_000_000) / 100),
        bank: D(((next() % 2_000_000) - 1_000_000) / 100),
        capital: D((next() % 5_000_000) / 100),
        stockSuspense: D((next() % 3_000_000) / 100),
        openingAdjustment: D(((next() % 2_000_000) - 500_000) / 100),
        debtors,
        balancingAmount: undefined,
      });
      const entries = projectOpening(base, CTX);
      if (!entries.length) continue;
      const t = totals(entries[0].lines);
      expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    }
    const loss = snap({
      cash: D(100),
      bank: D(0),
      stockSuspense: D(0),
      openingAdjustment: D(0),
      capital: D(500),
      debtors: [],
      balancingAmount: undefined,
    });
    const [e] = projectOpening(loss, CTX);
    expect(
      e.lines
        .find((l) => l.account.code === 'retained_earnings')!
        .debit.toFixed(2),
    ).toBe('400.00');
  });

  it('balancing on capital: capital takes the whole figure', () => {
    const base = snap({
      balancingTo: 'capital',
      capital: D(0),
      balancingAmount: undefined,
    });
    const [e] = projectOpening(base, CTX);
    expect(e.lines.some((l) => l.account.code === 'retained_earnings')).toBe(
      false,
    );
    expect(
      e.lines.find((l) => l.account.code === 'capital')!.credit.toFixed(2),
    ).toBe(openingBalancingAmount(base).toFixed(2));
  });

  it('a draft, another currency or all zeros posts nothing; the signed lines sum to zero', () => {
    expect(projectOpening(snap({ status: 'draft' }), CTX)).toEqual([]);
    expect(projectOpening(snap({ currency: 'USD' }), CTX)).toEqual([]);
    expect(
      projectOpening(
        snap({
          cash: D(0),
          bank: D(0),
          capital: D(0),
          stockSuspense: D(0),
          openingAdjustment: D(0),
          debtors: [],
          balancingAmount: undefined,
        }),
        CTX,
      ),
    ).toEqual([]);
    const s0 = snap();
    const sum = openingLines(s0).reduce((t, l) => t.plus(l.amount), D(0));
    expect(sum.toFixed(2)).toBe('0.00');
  });

  it('re-projecting the same opening gives the same entry', () => {
    expect(projectOpening(snap(), CTX)).toEqual(projectOpening(snap(), CTX));
  });
});
