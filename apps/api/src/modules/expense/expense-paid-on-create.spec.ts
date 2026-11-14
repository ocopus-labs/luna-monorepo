/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- reads the untyped in-memory double */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { projectExpense } from 'src/modules/ledger/projections/expense-projection';
import {
  type Row,
  D,
  makeDb,
  service,
  codeOf,
} from '../../../test/helpers/fake-expense-db';

/**
 * CQ-30: an expense added as already paid. Same people as mark-paid
 * (owners), same columns, same MARK_PAID audit and the same books entry as
 * adding it and then marking it paid; never into a closed month.
 */

describe('ExpenseService.create already paid (CQ-30)', () => {
  const base = {
    categoryId: 'cat-food',
    title: 'Milk',
    amount: 1200,
    expenseDate: '2026-10-05',
    paymentMethod: 'cash' as const,
  };
  /** A db whose touchAccounting re-arms are recorded. */
  const booksDb = (opts: { approvers?: number } = {}) => {
    const db = makeDb(opts);
    db.$executeRaw = jest.fn().mockResolvedValue(1);
    return db;
  };
  const touches = (db: any) =>
    db.$executeRaw.mock.calls
      .map((c: any[]) => c[0]?.values ?? [])
      .filter((v: unknown[]) => v.includes('expense'));
  const snapshot = (e: Row) => ({
    id: 'x',
    categoryId: e.categoryId,
    categoryName: 'Groceries',
    title: e.title,
    amount: e.amount,
    taxAmount: e.taxAmount ?? null,
    currency: e.currency,
    expenseDate: e.expenseDate,
    paymentMethod: e.paymentMethod,
    status: e.status,
    gstRegistered: false,
  });

  it('an owner’s paid expense is saved paid by them, in the same transaction', async () => {
    const db = booksDb();
    const row = await service(db).create(
      'r-1',
      { ...base, paid: true },
      'u-owner',
      undefined,
      'restaurant_owner',
    );
    expect(row).toMatchObject({
      status: 'paid',
      pendingApprover: null,
      approvedBy: { id: 'u-owner', name: 'Name u-owner' },
      paidBy: { id: 'u-owner', name: 'Name u-owner' },
      paymentMethod: 'cash',
    });
    expect(row.paidAt).toBeInstanceOf(Date);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.expenses).toHaveLength(1);
  });

  it('writes the same books entry, re-arm and MARK_PAID audit as create then mark paid', async () => {
    const once = booksDb();
    await service(once).create(
      'r-1',
      { ...base, paid: true },
      'u-owner',
      undefined,
      'restaurant_owner',
    );

    const twice = booksDb();
    const added = await service(twice).create(
      'r-1',
      { ...base },
      'u-owner',
      undefined,
      'restaurant_owner',
    );
    await service(twice).markAsPaid('r-1', added.id, 'u-owner');

    const a = once.expenses[0];
    const b = twice.expenses[0];
    for (const k of [
      'status',
      'paidBy',
      'approvedBy',
      'pendingApprover',
      'paymentMethod',
      'currency',
    ]) {
      expect(a[k]).toEqual(b[k]);
    }
    expect(a.amount.toFixed(2)).toBe(b.amount.toFixed(2));
    // The books project from the final row: identical journal lines.
    expect(projectExpense(snapshot(a))).toEqual(projectExpense(snapshot(b)));
    const lines = projectExpense(snapshot(a))[0].lines.map(
      (l: any) => l.account,
    );
    expect(JSON.stringify(lines)).not.toContain('expenses_payable');
    // Both paths re-arm the expense's accounting outbox row.
    expect(touches(once).length).toBeGreaterThan(0);
    expect(touches(twice).length).toBeGreaterThan(0);
    // The same MARK_PAID audit row as the mark-paid endpoint writes.
    const paidAudit = (db: any) => {
      const r = db.audits.find((x: Row) => x.action === 'MARK_PAID');
      return r && { ...r, resourceId: 'x' };
    };
    expect(paidAudit(once)).toEqual(paidAudit(twice));
    expect(paidAudit(once)).toMatchObject({
      userId: 'u-owner',
      resource: 'expense',
      details: { title: 'Milk', amount: '1200.00' },
    });
    expect(once.audits.map((x: Row) => x.action)).toEqual([
      'CREATE',
      'MARK_PAID',
    ]);
    expect(once.audits[0].details).toMatchObject({
      status: 'paid',
      autoApproved: true,
    });
  });

  it.each([
    ['a manager (even auto-approved, alone)', 'u-ravi', 'manager', 0],
    ['a manager with an owner to approve', 'u-ravi', 'manager', 2],
    ['a staff member', 'u-asha', 'staff', 0],
  ])(
    '%s may not record it as paid: 403, nothing written',
    async (_l, user, role, approvers) => {
      const db = booksDb({ approvers });
      const err = await service(db)
        .create('r-1', { ...base, paid: true }, user, undefined, role)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect(codeOf(err)).toBe('EXPENSE_PAID_NOT_ALLOWED');
      expect(db.expenses).toHaveLength(0);
      expect(db.audits).toHaveLength(0);
    },
  );

  it('an unknown role (membership read) is refused too', async () => {
    const db = booksDb();
    const err = await service(db)
      .create('r-1', { ...base, paid: true }, 'u-nobody')
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('EXPENSE_PAID_NOT_ALLOWED');
    expect(db.expenses).toHaveLength(0);
  });

  it('needs a payment method', async () => {
    const db = booksDb();
    const err = await service(db)
      .create(
        'r-1',
        { ...base, paymentMethod: undefined, paid: true },
        'u-owner',
        undefined,
        'restaurant_owner',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(codeOf(err)).toBe('EXPENSE_PAYMENT_METHOD_REQUIRED');
    expect(db.expenses).toHaveLength(0);
  });

  it('paid: false (or absent) keeps today’s rule: approved, not paid', async () => {
    const db = booksDb();
    const row = await service(db).create(
      'r-1',
      { ...base, paid: false },
      'u-owner',
      undefined,
      'restaurant_owner',
    );
    expect(row.status).toBe('approved');
    expect(row.paidBy).toBeNull();
    expect(db.audits.map((x: Row) => x.action)).toEqual(['CREATE']);
  });

  it('never into a closed month: 409 PERIOD_CLOSED, nothing written', async () => {
    const db = booksDb();
    db.ledgerPeriodLock = {
      findUnique: jest
        .fn()
        .mockResolvedValue({ lockedThrough: D('2026-10-31') }),
    };
    const err = await service(db)
      .create(
        'r-1',
        { ...base, paid: true },
        'u-owner',
        undefined,
        'restaurant_owner',
      )
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('PERIOD_CLOSED');
    expect(db.expenses).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });
});
