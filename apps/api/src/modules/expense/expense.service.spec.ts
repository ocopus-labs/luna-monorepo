import { Prisma } from '@prisma/client';
import { foldExpenseSummary, toMinor } from './expense-summary';
import { bookDate } from '../ledger/journal-math';
import { projectExpense } from '../ledger/projections/expense-projection';

import {
  type Row,
  D,
  dec,
  makeDb,
  seed,
  service,
  codeOf,
} from '../../../test/helpers/fake-expense-db';

/**
 * Expense money path (finance-brief phase B): BE-FIN-05 (calendar-date
 * ranges), -08 (rejected never counts), -11 (no self-approval), -12
 * (conditional transitions), -13 (stop repeating, whitelisted edits), -14
 * (delete only pending/rejected), -16 (export limit), -32 (business currency).
 *
 * The prisma double is a tiny in-memory table: `updateMany`/`deleteMany`
 * honour their `where` (status, updatedAt), so a lost race really leaves the
 * row as the winner wrote it.
 */

describe('ExpenseService.getSummary (BE-FIN-08, -05)', () => {
  it('rejected spend never counts in the total, categories or months', async () => {
    const db = makeDb();
    seed(db, { amount: dec(1000), status: 'approved' });
    seed(db, { amount: dec(500), status: 'rejected', categoryId: 'cat-food' });
    const s = await service(db).getSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.totalAmount).toBe(1000);
    expect(s.rejectedAmount).toBe(500);
    expect(s.approvedAmount).toBe(1000);
    expect(s.categories).toEqual([
      {
        categoryId: 'cat-rent',
        name: 'Rent',
        color: 'chart-1',
        amount: 1000,
        count: 1,
      },
    ]);
    expect(s.categoryBreakdown).toEqual({ Rent: 1000 });
    expect(s.monthlyTrend).toEqual([
      {
        month: '2026-10',
        amount: 1000,
        pendingAmount: 0,
        approvedAmount: 1000,
        paidAmount: 0,
      },
    ]);
    expect(s.counts).toMatchObject({ all: 2, approved: 1, rejected: 1 });
  });

  it('sums in paise: 100.10 + 200.20 = 300.30 exactly', async () => {
    const db = makeDb();
    seed(db, { amount: dec('100.10'), status: 'pending' });
    seed(db, { amount: dec('200.20'), status: 'paid' });
    const s = await service(db).getSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.totalAmount).toBe(300.3);
    expect(s.pendingAmount).toBe(100.1);
    expect(s.paidAmount).toBe(200.2);
  });

  it('the range is inclusive calendar dates (D9): 31 Oct in, 1 Nov out', async () => {
    const db = makeDb();
    seed(db, { amount: dec(10), expenseDate: D('2026-10-31') });
    seed(db, { amount: dec(20), expenseDate: D('2026-11-01') });
    seed(db, { amount: dec(40), expenseDate: D('2026-10-01') });
    const s = await service(db).getSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.totalAmount).toBe(50);
    expect(s.from).toBe('2026-10-01');
    expect(s.to).toBe('2026-10-31');
  });

  it('counts only the business currency and only this business', async () => {
    const db = makeDb();
    seed(db, { amount: dec(10) });
    seed(db, { amount: dec(99), currency: 'USD' });
    seed(db, { amount: dec(77), businessId: 'r-2' });
    const s = await service(db).getSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.totalAmount).toBe(10);
  });

  it.each([
    ['2026-10-31', '2026-10-01'],
    ['2026-01-01', '2027-01-02'],
    ['2026-10-01', undefined],
    ['2026-02-30', '2026-03-01'],
  ])('refuses %s → %s with FINANCE_RANGE_INVALID', async (from, to) => {
    const db = makeDb();
    const err = await service(db)
      .getSummary('r-1', from, to as string | undefined)
      .catch((e) => e);
    expect(codeOf(err)).toBe('FINANCE_RANGE_INVALID');
  });

  it('foldExpenseSummary sorts categories largest first', () => {
    const s = foldExpenseSummary({
      from: null,
      to: null,
      currency: 'INR',
      asOf: 'now',
      byStatus: [],
      byCategory: [
        { categoryId: 'a', amount: dec(5), count: 1 },
        { categoryId: 'b', amount: dec(50), count: 1 },
      ],
      byDay: [],
      categories: new Map([
        ['a', { id: 'a', name: 'A', color: 'chart-1' }],
        ['b', { id: 'b', name: 'B', color: 'chart-2' }],
      ]),
    });
    expect(s.categories.map((c) => c.categoryId)).toEqual(['b', 'a']);
    expect(toMinor(dec('0.105'))).toBe(11);
  });
});

describe('ExpenseService.create (BE-FIN-32, -13, D9)', () => {
  const base = {
    categoryId: 'cat-rent',
    title: ' Rent ',
    amount: 1200.5,
    expenseDate: '2026-10-05',
    paymentMethod: 'bank_transfer' as const,
  };

  it('stores the business currency, a 2 dp Decimal and the calendar date', async () => {
    const db = makeDb({ currency: 'USD' });
    const row = await service(db).create('r-1', { ...base }, 'u-asha');
    const stored = db.expenses[0];
    expect(stored.currency).toBe('USD');
    expect(stored.amount).toBeInstanceOf(Prisma.Decimal);
    expect(stored.amount.toFixed(2)).toBe('1200.50');
    expect(stored.expenseDate.toISOString()).toBe('2026-10-05T00:00:00.000Z');
    expect(stored.status).toBe('pending');
    expect(row.pendingApprover).toBe('manager_or_owner');
    expect(row.expenseDate).toBe('2026-10-05');
    expect(row.title).toBe('Rent');
    expect(db.audits[0]).toMatchObject({
      action: 'CREATE',
      resource: 'expense',
    });
  });

  it('an owner’s expense is saved approved by the owner, audited as auto-approved', async () => {
    const db = makeDb();
    const row = await service(db).create('r-1', { ...base }, 'u-owner');
    expect(row).toMatchObject({
      status: 'approved',
      pendingApprover: null,
      approvedBy: { id: 'u-owner', name: 'Name u-owner' },
    });
    expect(db.expenses[0].approvedAt).toBeInstanceOf(Date);
    expect(db.audits[0]).toMatchObject({
      details: expect.objectContaining({ autoApproved: true }),
    });
    expect(db.businessUser.count).not.toHaveBeenCalled();
  });

  it('a manager’s expense waits for an owner', async () => {
    const db = makeDb({ approvers: 2 });
    const row = await service(db).create(
      'r-1',
      { ...base },
      'u-ravi',
      undefined,
      'manager',
    );
    expect(row).toMatchObject({
      status: 'pending',
      pendingApprover: 'owner',
      approvedBy: null,
    });
    expect(db.businessUser.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        businessId: 'r-1',
        status: 'active',
        userId: { not: 'u-ravi' },
      }),
    });
  });

  it('a manager with no other approver in the business is approved straight away', async () => {
    const db = makeDb({ approvers: 0 });
    const row = await service(db).create(
      'r-1',
      { ...base },
      'u-ravi',
      undefined,
      'manager',
    );
    expect(row).toMatchObject({
      status: 'approved',
      approvedBy: { id: 'u-ravi', name: 'Name u-ravi' },
    });
  });

  it('a staff expense waits for any manager or owner, even in a one-owner business', async () => {
    const db = makeDb({ approvers: 0 });
    const row = await service(db).create(
      'r-1',
      { ...base },
      'u-asha',
      undefined,
      'staff',
    );
    expect(row).toMatchObject({
      status: 'pending',
      pendingApprover: 'manager_or_owner',
    });
  });

  it('refuses a repeat that ends before the expense date', async () => {
    const db = makeDb();
    const err = await service(db)
      .create(
        'r-1',
        {
          ...base,
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringEndDate: '2026-10-04',
        },
        'u-asha',
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
    expect(db.expenses).toHaveLength(0);
  });

  it('refuses a repeat without a frequency', async () => {
    const db = makeDb();
    const err = await service(db)
      .create('r-1', { ...base, isRecurring: true }, 'u-asha')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
  });

  it.each(['2026-02-31', '2026-13-01'])(
    'refuses %s instead of rolling the date',
    async (day) => {
      const db = makeDb();
      const err = await service(db)
        .create('r-1', { ...base, expenseDate: day }, 'u-asha')
        .catch((e) => e);
      expect(err.status).toBe(400);
      expect(db.expenses).toHaveLength(0);
    },
  );

  it('refuses a hidden category and another business’s category', async () => {
    const db = makeDb();
    const hidden = await service(db)
      .create('r-1', { ...base, categoryId: 'cat-old' }, 'u-asha')
      .catch((e) => e);
    expect(codeOf(hidden)).toBe('EXPENSE_CATEGORY_INACTIVE');
    const foreign = await service(db)
      .create('r-1', { ...base, categoryId: 'cat-other-biz' }, 'u-asha')
      .catch((e) => e);
    expect(foreign.status).toBe(404);
    expect(db.expenses).toHaveLength(0);
  });
});

describe('ExpenseService approvals (BE-FIN-11, -12, D8)', () => {
  it('a manager approving their own expense is 403 EXPENSE_SELF_APPROVAL', async () => {
    const db = makeDb({ approvers: 2 });
    seed(db, { id: 'e-own', createdBy: 'u-ravi' });
    const err = await service(db)
      .approve('r-1', 'e-own', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_SELF_APPROVAL');
    expect(db.expenses[0].status).toBe('pending');
  });

  it('rejecting your own is refused the same way', async () => {
    const db = makeDb({ approvers: 2 });
    seed(db, { id: 'e-own', createdBy: 'u-ravi' });
    const err = await service(db)
      .reject('r-1', 'e-own', 'u-ravi', 'nope')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_SELF_APPROVAL');
  });

  it('another manager approves; reviewer and time are recorded', async () => {
    const db = makeDb({ approvers: 2 });
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    const row = await service(db).approve('r-1', 'e-1', 'u-ravi');
    expect(row.status).toBe('approved');
    expect(row.approvedBy).toEqual({ id: 'u-ravi', name: 'Name u-ravi' });
    expect(db.audits.at(-1)).toMatchObject({
      action: 'APPROVE',
      resourceId: 'e-1',
    });
  });

  it('a manager’s expense waits for an owner: another manager is 403 EXPENSE_APPROVER_REQUIRED', async () => {
    const db = makeDb();
    seed(db, { id: 'e-m', createdBy: 'u-priya', pendingApprover: 'owner' });
    const err = await service(db)
      .approve('r-1', 'e-m', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_APPROVER_REQUIRED');
    expect(err.getResponse().details).toEqual({ pendingApprover: 'owner' });
    const rej = await service(db)
      .reject('r-1', 'e-m', 'u-ravi', 'no')
      .catch((e) => e);
    expect(codeOf(rej)).toBe('EXPENSE_APPROVER_REQUIRED');
    const row = await service(db).approve('r-1', 'e-m', 'u-owner');
    expect(row).toMatchObject({ status: 'approved', pendingApprover: null });
  });

  it('the role from the controller is used when given (no membership read)', async () => {
    const db = makeDb();
    seed(db, { id: 'e-m', createdBy: 'u-priya', pendingApprover: 'owner' });
    const row = await service(db).approve(
      'r-1',
      'e-m',
      'u-fo',
      undefined,
      undefined,
      undefined,
      'franchise_owner',
    );
    expect(row.status).toBe('approved');
    expect(db.businessUser.findFirst).not.toHaveBeenCalled();
  });

  it('two approvers racing: the loser gets 409 and the row stays as the winner left it', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    // The loser read the row while it was pending…
    const stale = { ...db.expenses[0] };
    db.expense.findFirst.mockImplementationOnce(() =>
      Promise.resolve({
        ...stale,
        category: null,
        creator: null,
        approver: null,
        payer: null,
      }),
    );
    // …and the winner committed a rejection before the loser's write.
    Object.assign(db.expenses[0], {
      status: 'rejected',
      approvedBy: 'u-priya',
      rejectionReason: 'Duplicate',
      updatedAt: new Date('2026-10-08T09:30:00.000Z'),
    });
    const err = await service(db)
      .approve('r-1', 'e-1', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
    expect(err.getResponse().details).toEqual({ status: 'rejected' });
    expect(db.expenses[0]).toMatchObject({
      status: 'rejected',
      approvedBy: 'u-priya',
    });
  });

  it('an edit between read and approve (same status, new version) is 409', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    const stale = { ...db.expenses[0] };
    db.expense.findFirst.mockImplementationOnce(() =>
      Promise.resolve({
        ...stale,
        category: null,
        creator: null,
        approver: null,
        payer: null,
      }),
    );
    Object.assign(db.expenses[0], {
      amount: dec(9999),
      updatedAt: new Date('2026-10-08T09:45:00.000Z'),
    });
    const err = await service(db)
      .approve('r-1', 'e-1', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
    expect(db.expenses[0].status).toBe('pending');
  });

  it('a stale expectedUpdatedAt from the reviewer’s screen is 409', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    const err = await service(db)
      .approve(
        'r-1',
        'e-1',
        'u-ravi',
        undefined,
        undefined,
        '2026-10-01T00:00:00.000Z',
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
    expect(db.expenses[0].status).toBe('pending');
  });

  it('approving an approved expense is 409, not a second approval', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', status: 'approved', approvedBy: 'u-priya' });
    const err = await service(db)
      .approve('r-1', 'e-1', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
    expect(db.expenses[0].approvedBy).toBe('u-priya');
  });

  it('reject keeps the reason apart from the notes', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', notes: 'Paid from petty cash' });
    const row = await service(db).reject(
      'r-1',
      'e-1',
      'u-ravi',
      '  Duplicate bill ',
    );
    expect(row.status).toBe('rejected');
    expect(row.rejectionReason).toBe('Duplicate bill');
    expect(row.notes).toBe('Paid from petty cash');
  });

  it('mark paid: approved → paid with who and when; pending is 409', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', status: 'approved' });
    seed(db, { id: 'e-2', status: 'pending' });
    const row = await service(db).markAsPaid('r-1', 'e-1', 'u-owner');
    expect(row.status).toBe('paid');
    expect(row.paidBy).toEqual({ id: 'u-owner', name: 'Name u-owner' });
    expect(row.paidAt).toBeInstanceOf(Date);
    const err = await service(db)
      .markAsPaid('r-1', 'e-2', 'u-owner')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
  });

  it('a manager who edited an expense can’t decide on it (D8)', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    db.audits.push({
      businessId: 'r-1',
      resource: 'expense',
      resourceId: 'e-1',
      action: 'UPDATE',
      userId: 'u-ravi',
    });
    const err = await service(db)
      .approve('r-1', 'e-1', 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_SELF_APPROVAL');
    const row = await service(db).approve('r-1', 'e-1', 'u-priya');
    expect(row.status).toBe('approved');
  });

  it('a manager’s edit of a staff expense sends it to an owner, and they can’t approve it', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', createdBy: 'u-asha' });
    const edited = await service(db).update(
      'r-1',
      'e-1',
      { amount: 50000 },
      'u-ravi',
    );
    expect(edited).toMatchObject({
      status: 'pending',
      pendingApprover: 'owner',
    });
    const err = await service(db)
      .approve('r-1', 'e-1', 'u-ravi')
      .catch((e) => e);
    expect(['EXPENSE_APPROVER_REQUIRED', 'EXPENSE_SELF_APPROVAL']).toContain(
      codeOf(err),
    );
    expect((await service(db).approve('r-1', 'e-1', 'u-owner')).status).toBe(
      'approved',
    );
  });

  it('acts only inside the caller’s business', async () => {
    const db = makeDb();
    seed(db, { id: 'e-x', businessId: 'r-2' });
    const err = await service(db)
      .approve('r-1', 'e-x', 'u-ravi')
      .catch((e) => e);
    expect(err.status).toBe(404);
    expect(db.expenses[0].status).toBe('pending');
  });
});

describe('ExpenseService edits and repeats (BE-FIN-12, -13)', () => {
  it('writes only whitelisted fields', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1' });
    await service(db).update(
      'r-1',
      'e-1',
      {
        amount: 1500,
        status: 'paid',
        businessId: 'r-2',
        createdBy: 'u-evil',
        approvedBy: 'u-evil',
      } as never,
      'u-ravi',
    );
    expect(db.expenses[0]).toMatchObject({
      status: 'pending',
      businessId: 'r-1',
      createdBy: 'u-asha',
      approvedBy: null,
    });
    expect(db.expenses[0].amount.toFixed(2)).toBe('1500.00');
  });

  it('a manager editing an approved expense sends it back to an owner', async () => {
    const db = makeDb();
    seed(db, {
      id: 'e-1',
      status: 'approved',
      approvedBy: 'u-owner',
      pendingApprover: null,
    });
    const row = await service(db).update('r-1', 'e-1', { amount: 1 }, 'u-ravi');
    expect(row).toMatchObject({
      status: 'pending',
      pendingApprover: 'owner',
      approvedBy: null,
    });
    expect(db.audits.at(-1)).toMatchObject({
      action: 'UPDATE',
      details: expect.objectContaining({
        statusBefore: 'approved',
        status: 'pending',
        autoApproved: false,
      }),
    });
  });

  it('an owner editing keeps it approved (and approves a pending one)', async () => {
    const db = makeDb();
    seed(db, {
      id: 'e-1',
      status: 'approved',
      approvedBy: 'u-ravi',
      pendingApprover: null,
    });
    seed(db, { id: 'e-2', status: 'pending' });
    const a = await service(db).update('r-1', 'e-1', { amount: 2 }, 'u-owner');
    expect(a).toMatchObject({
      status: 'approved',
      approvedBy: { id: 'u-owner', name: 'Name u-owner' },
    });
    const b = await service(db).update(
      'r-1',
      'e-2',
      { title: 'Milk' },
      'u-owner',
    );
    expect(b).toMatchObject({ status: 'approved', pendingApprover: null });
  });

  it('a paid or rejected expense cannot be edited', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', status: 'paid' });
    seed(db, { id: 'e-2', status: 'rejected' });
    for (const id of ['e-1', 'e-2']) {
      const err = await service(db)
        .update('r-1', id, { amount: 1 }, 'u-owner')
        .catch((e) => e);
      expect(codeOf(err)).toBe('EXPENSE_STATUS_CHANGED');
    }
    expect(db.expenses[0].amount.toFixed(2)).toBe('1000.00');
  });

  it('moving the date past the repeat end is refused', async () => {
    const db = makeDb();
    seed(db, {
      id: 'e-1',
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringEndDate: D('2026-12-31'),
    });
    const err = await service(db)
      .update('r-1', 'e-1', { expenseDate: '2027-01-05' }, 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
  });

  it('stops an approved monthly template', async () => {
    const db = makeDb();
    seed(db, {
      id: 'tpl',
      status: 'approved',
      isRecurring: true,
      recurringFrequency: 'monthly',
    });
    const row = await service(db).updateRecurrence(
      'r-1',
      'tpl',
      { isRecurring: false },
      'u-ravi',
    );
    expect(row.isRecurring).toBe(false);
    expect(row.status).toBe('approved');
    expect(db.audits.at(-1)).toMatchObject({ action: 'STOP_RECURRING' });
  });

  it('a generated copy can’t move onto a date another copy already holds', async () => {
    const db = makeDb();
    seed(db, {
      id: 'c-1',
      recurringSourceId: 'tpl',
      expenseDate: D('2026-10-03'),
    });
    seed(db, {
      id: 'c-2',
      recurringSourceId: 'tpl',
      expenseDate: D('2026-11-03'),
    });
    const err = await service(db)
      .update('r-1', 'c-2', { expenseDate: '2026-10-03' }, 'u-ravi')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
  });

  it('a repeat end before the expense date is 400', async () => {
    const db = makeDb();
    seed(db, {
      id: 'tpl',
      isRecurring: true,
      recurringFrequency: 'monthly',
      expenseDate: D('2026-10-03'),
    });
    const err = await service(db)
      .updateRecurrence(
        'r-1',
        'tpl',
        { recurringEndDate: '2026-10-02' },
        'u-ravi',
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
  });

  it('a rejected or non-repeating expense has no repeat to change', async () => {
    const db = makeDb();
    seed(db, {
      id: 'rej',
      status: 'rejected',
      isRecurring: true,
      recurringFrequency: 'weekly',
    });
    seed(db, { id: 'once' });
    for (const id of ['rej', 'once']) {
      const err = await service(db)
        .updateRecurrence('r-1', id, { isRecurring: false }, 'u-ravi')
        .catch((e) => e);
      expect(codeOf(err)).toBe('EXPENSE_RECURRING_INVALID');
    }
  });
});

describe('ExpenseService.delete (BE-FIN-14, D8)', () => {
  it.each(['approved', 'paid'])(
    'a %s expense is 409 EXPENSE_NOT_DELETABLE',
    async (status) => {
      const db = makeDb();
      seed(db, { id: 'e-1', status });
      const err = await service(db)
        .delete('r-1', 'e-1', 'u-owner')
        .catch((e) => e);
      expect(codeOf(err)).toBe('EXPENSE_NOT_DELETABLE');
      expect(db.expenses).toHaveLength(1);
    },
  );

  it('a rejected expense is deleted with its full before-values audited', async () => {
    const db = makeDb();
    seed(db, {
      id: 'e-1',
      status: 'rejected',
      amount: dec('450.75'),
      rejectionReason: 'Duplicate',
    });
    await service(db).delete('r-1', 'e-1', 'u-owner');
    expect(db.expenses).toHaveLength(0);
    expect(db.audits.at(-1)).toMatchObject({
      action: 'DELETE',
      resourceId: 'e-1',
      details: {
        before: expect.objectContaining({
          amount: '450.75',
          expenseDate: '2026-10-03',
          categoryId: 'cat-rent',
          categoryName: 'Rent',
          status: 'rejected',
        }),
      },
    });
  });

  it('approved between read and delete: 409 and the row survives', async () => {
    const db = makeDb();
    seed(db, { id: 'e-1', status: 'pending' });
    const stale = { ...db.expenses[0] };
    db.expense.findFirst.mockImplementationOnce(() =>
      Promise.resolve({
        ...stale,
        category: null,
        creator: null,
        approver: null,
        payer: null,
      }),
    );
    db.expenses[0].status = 'approved';
    const err = await service(db)
      .delete('r-1', 'e-1', 'u-owner')
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPENSE_NOT_DELETABLE');
    expect(db.expenses).toHaveLength(1);
  });
});

describe('ExpenseService lists and export (BE-FIN-05, -16, -33)', () => {
  it('status takes a comma list; counts ignore the status filter', async () => {
    const db = makeDb();
    seed(db, { status: 'approved' });
    seed(db, { status: 'paid' });
    seed(db, { status: 'rejected' });
    seed(db, { status: 'pending', expenseDate: D('2026-09-30') });
    const res = await service(db).findAll('r-1', {
      status: 'approved,paid',
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(res.expenses.map((e) => e.status).sort()).toEqual([
      'approved',
      'paid',
    ]);
    expect(res.total).toBe(2);
    expect(res.counts).toEqual({
      all: 3,
      pending: 0,
      approved: 1,
      paid: 1,
      rejected: 1,
    });
    expect(res.currency).toBe('INR');
  });

  it('pending queue is oldest first with a total', async () => {
    const db = makeDb();
    seed(db, { status: 'pending' });
    seed(db, { status: 'approved' });
    const res = await service(db).findPending('r-1', { limit: 20, offset: 0 });
    expect(res.total).toBe(1);
    expect(db.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: 20,
      }),
    );
  });

  it('export: more than the row limit is 413 EXPORT_TOO_LARGE', async () => {
    const db = makeDb();
    db.expense.count.mockResolvedValueOnce(50_001);
    const err = await service(db)
      .exportExpenses('r-1', {})
      .catch((e) => e);
    expect(codeOf(err)).toBe('EXPORT_TOO_LARGE');
    expect(err.getStatus()).toBe(413);
  });

  it('export pages past 1,000 rows instead of truncating', async () => {
    const db = makeDb();
    for (let i = 0; i < 1001; i++) {
      seed(db, { id: `x-${String(i).padStart(4, '0')}`, status: 'approved' });
    }
    let call = 0;
    db.expense.findMany.mockImplementation(({ take }: any) => {
      const start = call++ * take;
      return Promise.resolve(
        db.expenses.slice(start, start + take).map((e: Row) => ({
          ...e,
          category: {
            id: 'cat-rent',
            name: 'Rent',
            color: 'chart-1',
            isActive: true,
          },
          creator: { id: e.createdBy, name: 'Asha' },
          approver: null,
          payer: null,
        })),
      );
    });
    const { rows } = await service(db).exportExpenses('r-1', {
      status: 'approved,paid',
    });
    expect(rows).toHaveLength(1001);
  });
});

describe('ExpenseService and a closed month (RX-45 hard lock)', () => {
  const closedThrough = (db: any, day: string) => {
    db.ledgerPeriodLock = {
      findUnique: jest.fn().mockResolvedValue({
        lockedThrough: new Date(`${day}T00:00:00.000Z`),
      }),
    };
    db.$executeRaw = jest.fn().mockResolvedValue(1);
    return db;
  };
  const base = {
    categoryId: 'cat-rent',
    title: 'Rent',
    amount: 100,
    paymentMethod: 'bank_transfer' as const,
  };

  it('create on or before the lock: 409 PERIOD_CLOSED, nothing written; the next day is open', async () => {
    const db = closedThrough(makeDb(), '2026-09-30');
    const err = await service(db)
      .create('r-1', { ...base, expenseDate: '2026-09-30' }, 'u-owner')
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('PERIOD_CLOSED');
    expect(db.expenses).toHaveLength(0);
    // The shared close lock is held while checking.
    expect(String(db.$executeRaw.mock.calls[0][0].sql)).toContain(
      'pg_advisory_xact_lock_shared',
    );
    await service(db).create(
      'r-1',
      { ...base, expenseDate: '2026-10-01' },
      'u-owner',
    );
    expect(db.expenses).toHaveLength(1);
  });

  it('an expense in a closed month can’t be edited, and none moves into one', async () => {
    const db = closedThrough(makeDb(), '2026-09-30');
    seed(db, { id: 'old', expenseDate: D('2026-09-20') });
    seed(db, { id: 'new', expenseDate: D('2026-10-05') });
    expect(
      codeOf(
        await service(db)
          .update('r-1', 'old', { amount: 5 }, 'u-owner')
          .catch((e: unknown) => e),
      ),
    ).toBe('PERIOD_CLOSED');
    expect(
      codeOf(
        await service(db)
          .update('r-1', 'new', { expenseDate: '2026-09-29' }, 'u-owner')
          .catch((e: unknown) => e),
      ),
    ).toBe('PERIOD_CLOSED');
    expect(db.expenses.find((e: any) => e.id === 'old').amount.toFixed(2)).toBe(
      '1000.00',
    );
    await service(db).update('r-1', 'new', { amount: 7 }, 'u-owner');
    expect(db.expenses.find((e: any) => e.id === 'new').amount.toFixed(2)).toBe(
      '7.00',
    );
  });

  // F-1: paying is an act of today, like a supplier payment (`paidOn`) or a
  // customer receipt (`receivedOn`), which are checked on the payment's date,
  // not the bill's. Today is never closed (a month closes only after it
  // ends), so the payment is not refused: the projector books the
  // payable → cash change on the first open day and the closed month's
  // journal stays as it was (see the projection test below).
  it('an approved expense dated in a closed month can still be marked paid', async () => {
    const db = closedThrough(makeDb(), '2026-09-30');
    seed(db, { id: 'old', status: 'approved', expenseDate: D('2026-09-20') });
    const row = await service(db).markAsPaid('r-1', 'old', 'u-owner');
    expect(row.status).toBe('paid');
    expect(db.expenses.find((e: any) => e.id === 'old').status).toBe('paid');
    // The closed month's own expense fields are untouched.
    expect(db.expenses.find((e: any) => e.id === 'old').amount.toFixed(2)).toBe(
      '1000.00',
    );
  });

  it('the paid posting of a closed-month expense lands on the first open day', () => {
    const [entry] = projectExpense({
      id: 'old',
      categoryId: 'cat-rent',
      categoryName: 'Rent',
      title: 'Rent',
      amount: dec(1000),
      taxAmount: dec(0),
      currency: 'INR',
      expenseDate: D('2026-09-20'),
      paymentMethod: 'bank_transfer',
      status: 'paid',
      gstRegistered: false,
    });
    expect(entry.documentDate).toBe('2026-09-20');
    expect(bookDate(entry.documentDate, '2026-09-30')).toBe('2026-10-01');
  });
});
