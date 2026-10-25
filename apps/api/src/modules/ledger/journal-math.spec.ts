import { Prisma } from '@prisma/client';
import { templateAccount, salesAccount } from './chart-of-accounts';
import {
  allocate,
  bookDate,
  buildLines,
  dec,
  entryFingerprint,
  reversedLines,
  totals,
} from './journal-math';

const D = (v: number | string) => new Prisma.Decimal(v);

describe('journal math (RX-28)', () => {
  it('buildLines merges per account and party, drops zeros, rounds to the paisa', () => {
    const lines = buildLines([
      { account: templateAccount('cash'), amount: D('100.004') },
      { account: templateAccount('cash'), amount: D(5) },
      { account: salesAccount(5), amount: D(-105) },
      { account: templateAccount('round_off'), amount: D(0) },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0].account.code).toBe('cash');
    expect(lines[0].debit.toFixed(2)).toBe('105.00');
    expect(lines[1].credit.toFixed(2)).toBe('105.00');
  });

  it('keeps one line per party on a control account', () => {
    const lines = buildLines([
      {
        account: templateAccount('debtors'),
        amount: D(10),
        partyType: 'customer',
        partyId: 'a',
      },
      {
        account: templateAccount('debtors'),
        amount: D(5),
        partyType: 'customer',
        partyId: 'b',
      },
      { account: templateAccount('cash'), amount: D(-15) },
    ]);
    expect(lines.filter((l) => l.account.code === 'debtors')).toHaveLength(2);
  });

  it('refuses an unbalanced or one-sided entry', () => {
    expect(() =>
      buildLines([
        { account: templateAccount('cash'), amount: D(10) },
        { account: salesAccount(5), amount: D(-9.99) },
      ]),
    ).toThrow(/Unbalanced/);
    expect(buildLines([])).toEqual([]);
  });

  it('allocate splits to the paisa and always adds up', () => {
    for (let i = 0; i < 500; i++) {
      const total = D((Math.round(Math.random() * 1e6) / 100).toFixed(2));
      const w = new Map<string, Prisma.Decimal>();
      const n = 1 + (i % 6);
      for (let k = 0; k < n; k++) w.set(`k${k}`, D(Math.random() * 1000));
      const out = allocate(total, w, 'fallback');
      const sum = [...out.values()].reduce((s, v) => s.plus(v), D(0));
      expect(sum.toFixed(2)).toBe(total.toFixed(2));
      for (const v of out.values())
        expect(v.decimalPlaces()).toBeLessThanOrEqual(2);
    }
    expect([...allocate(D(10), new Map(), 'fb')]).toEqual([['fb', D(10)]]);
    const neg = allocate(
      D(-10),
      new Map([
        ['a', D(1)],
        ['b', D(2)],
      ]),
      'fb',
    );
    expect([...neg.values()].reduce((s, v) => s.plus(v), D(0)).toFixed(2)).toBe(
      '-10.00',
    );
  });

  it('a reversal swaps sides; the fingerprint ignores line order and narration', () => {
    const lines = buildLines([
      { account: templateAccount('cash'), amount: D(10) },
      { account: salesAccount(5), amount: D(-10) },
    ]);
    const rev = reversedLines(lines);
    expect(totals(rev).debit.toFixed(2)).toBe('10.00');
    expect(rev[0].credit.toFixed(2)).toBe('10.00');
    const base = {
      sourceType: 'sales_invoice',
      sourceId: 'o',
      currency: 'INR',
      documentDate: '2026-10-01',
    };
    expect(entryFingerprint({ ...base, lines })).toBe(
      entryFingerprint({ ...base, lines: [...lines].reverse() }),
    );
    expect(entryFingerprint({ ...base, lines })).not.toBe(
      entryFingerprint({ ...base, documentDate: '2026-10-02', lines }),
    );
  });

  it('bookDate moves a closed-period document to the first open day', () => {
    expect(bookDate('2026-09-30', '2026-09-30')).toBe('2026-10-01');
    expect(bookDate('2026-09-15', null)).toBe('2026-09-15');
    expect(bookDate('2026-10-02', '2026-09-30')).toBe('2026-10-02');
    expect(dec('12.5').toFixed(2)).toBe('12.50');
    expect(dec('junk').toFixed(2)).toBe('0.00');
  });
});
