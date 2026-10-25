import { projectExpense, type ExpenseSnapshot } from './expense-projection';
import { totals } from '../journal-math';

const CAT = 'expense.cat.0f0e4c1a-1111-4222-8333-444455556666';
const base: ExpenseSnapshot = {
  id: 'e1',
  categoryId: '0f0e4c1a-1111-4222-8333-444455556666',
  categoryName: 'Electricity',
  title: 'MSEB bill',
  amount: '1180.00',
  taxAmount: '180.00',
  currency: 'INR',
  expenseDate: new Date('2026-10-05T00:00:00.000Z'),
  paymentMethod: 'bank_transfer',
  status: 'paid',
  gstRegistered: true,
};

const byCode = (e: ExpenseSnapshot) =>
  Object.fromEntries(
    projectExpense(e)[0].lines.map((l) => [l.account.code, l]),
  );

describe('projectExpense (RX-28)', () => {
  it('paid: Dr category (net) + Input GST, Cr the payment head; balances', () => {
    const [e] = projectExpense(base);
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe('1180.00');
    expect(t.credit.toFixed(2)).toBe('1180.00');
    const by = byCode(base);
    expect(by[CAT].debit.toFixed(2)).toBe('1000.00');
    expect(by[CAT].account.name).toBe('Electricity');
    expect(by['tax.input'].debit.toFixed(2)).toBe('180.00');
    expect(by.bank.credit.toFixed(2)).toBe('1180.00');
    expect(e.documentDate).toBe('2026-10-05');
  });

  it('approved but unpaid: credited to Expenses payable, not cash or bank', () => {
    const by = byCode({ ...base, status: 'approved', paymentMethod: 'cash' });
    expect(by.expenses_payable.credit.toFixed(2)).toBe('1180.00');
    expect(by.cash).toBeUndefined();
    expect(
      byCode({ ...base, paymentMethod: 'cash' }).cash.credit.toFixed(2),
    ).toBe('1180.00');
  });

  it('not GST-registered: the tax is part of the cost (no input credit)', () => {
    const by = byCode({ ...base, gstRegistered: false });
    expect(by[CAT].debit.toFixed(2)).toBe('1180.00');
    expect(by['tax.input']).toBeUndefined();
  });

  it('pending/rejected/missing post nothing; tax is capped at the amount', () => {
    expect(projectExpense({ ...base, status: 'pending' })).toEqual([]);
    expect(projectExpense({ ...base, status: 'rejected' })).toEqual([]);
    expect(projectExpense(null)).toEqual([]);
    const [capped] = projectExpense({ ...base, taxAmount: 5000 });
    expect(capped.lines.map((l) => l.account.code).sort()).toEqual([
      'bank',
      'tax.input',
    ]);
  });
});
