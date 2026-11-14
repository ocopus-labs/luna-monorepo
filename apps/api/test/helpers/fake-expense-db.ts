/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- an untyped in-memory double */
import { Prisma } from '@prisma/client';
import { ExpenseService } from 'src/modules/expense/expense.service';

/**
 * The expense specs' prisma double: a tiny in-memory table where
 * `updateMany`/`deleteMany` honour their `where` (status, updatedAt), so a
 * lost race really leaves the row as the winner wrote it.
 */
export type Row = Record<string, any>;

export const D = (key: string) => new Date(`${key}T00:00:00.000Z`);
export const dec = (v: string | number) => new Prisma.Decimal(v);

const OPS: Record<string, (actual: any, v: any) => boolean> = {
  not: (actual, v) => !matchValue(actual, v),
  in: (actual, v) => (v as unknown[]).includes(actual),
  gte: (actual, v) => actual >= v,
  lte: (actual, v) => actual <= v,
  gt: (actual, v) => actual > v,
  lt: (actual, v) => actual < v,
};

const isOperatorObject = (v: any) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

function matchValue(actual: any, expected: any): boolean {
  if (expected instanceof Date) {
    return actual instanceof Date && actual.getTime() === expected.getTime();
  }
  if (!isOperatorObject(expected)) return actual === expected;
  return Object.entries(expected).every(
    ([op, v]) => OPS[op]?.(actual, v) ?? false,
  );
}

const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([k, v]) => matchValue(row[k], v));

export const ROLES: Record<string, string> = {
  'u-asha': 'staff',
  'u-ravi': 'manager',
  'u-priya': 'manager',
  'u-owner': 'restaurant_owner',
};

export function makeDb(opts: { currency?: string; approvers?: number } = {}) {
  const expenses: Row[] = [];
  const categories: Row[] = [
    {
      id: 'cat-rent',
      businessId: 'r-1',
      name: 'Rent',
      color: 'chart-1',
      isActive: true,
    },
    {
      id: 'cat-food',
      businessId: 'r-1',
      name: 'Groceries',
      color: 'chart-2',
      isActive: true,
    },
    {
      id: 'cat-old',
      businessId: 'r-1',
      name: 'Old',
      color: 'chart-3',
      isActive: false,
    },
    {
      id: 'cat-other-biz',
      businessId: 'r-2',
      name: 'Theirs',
      color: 'chart-4',
      isActive: true,
    },
  ];
  const audits: Row[] = [];
  let clock = Date.parse('2026-10-08T10:00:00.000Z');
  const tick = () => new Date((clock += 1000));
  let seq = 0;
  const withRefs = (e: Row) => ({
    ...e,
    category: categories.find((c) => c.id === e.categoryId) ?? null,
    creator: { id: e.createdBy, name: `Name ${e.createdBy}` },
    approver: e.approvedBy
      ? { id: e.approvedBy, name: `Name ${e.approvedBy}` }
      : null,
    payer: e.paidBy ? { id: e.paidBy, name: `Name ${e.paidBy}` } : null,
  });

  const groupBy = ({ by, where, _sum, _count }: any) => {
    const groups = new Map<string, Row>();
    for (const e of expenses.filter((r) => matches(r, where))) {
      const key = by
        .map((k: string) =>
          String(e[k] instanceof Date ? e[k].toISOString() : e[k]),
        )
        .join('|');
      const g =
        groups.get(key) ??
        Object.fromEntries([
          ...by.map((k: string) => [k, e[k]]),
          ['_sum', { amount: _sum ? dec(0) : undefined }],
          ['_count', { _all: 0 }],
        ]);
      if (_sum) g._sum.amount = g._sum.amount.add(e.amount);
      if (_count) g._count._all += 1;
      groups.set(key, g);
    }
    return Promise.resolve([...groups.values()]);
  };

  const db: any = {
    expenses,
    audits,
    business: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: 'Asia/Kolkata',
        currency: opts.currency ?? 'INR',
      }),
    },
    businessUser: {
      // Other active direct approvers besides the author.
      count: jest.fn().mockResolvedValue(opts.approvers ?? 3),
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve(
          ROLES[where.userId] ? { role: ROLES[where.userId] } : null,
        ),
      ),
    },
    auditLog: {
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve(audits.find((a) => matches(a, where)) ?? null),
      ),
      create: jest.fn(({ data }: any) => {
        audits.push(data);
        return Promise.resolve(data);
      }),
    },
    expenseCategory: {
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve(categories.find((c) => matches(c, where)) ?? null),
      ),
      findMany: jest.fn(({ where }: any) =>
        Promise.resolve(categories.filter((c) => matches(c, where))),
      ),
    },
    expense: {
      create: jest.fn(({ data }: any) => {
        const now = tick();
        const row = {
          id: `e-${++seq}`,
          recurringSourceId: null,
          approvedBy: null,
          approvedAt: null,
          paidBy: null,
          paidAt: null,
          rejectionReason: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        expenses.push(row);
        return Promise.resolve(withRefs(row));
      }),
      findFirst: jest.fn(({ where }: any) => {
        const row = expenses.find((r) => matches(r, where));
        return Promise.resolve(row ? withRefs({ ...row }) : null);
      }),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(({ where, take }: any) =>
        Promise.resolve(
          expenses
            .filter((r) => matches(r, where))
            .slice(0, take ?? undefined)
            .map(withRefs),
        ),
      ),
      count: jest.fn(({ where }: any) =>
        Promise.resolve(expenses.filter((r) => matches(r, where)).length),
      ),
      updateMany: jest.fn(({ where, data }: any) => {
        const hit = expenses.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data, { updatedAt: tick() });
        return Promise.resolve({ count: hit.length });
      }),
      deleteMany: jest.fn(({ where }: any) => {
        const before = expenses.length;
        for (let i = expenses.length - 1; i >= 0; i--) {
          if (matches(expenses[i], where)) expenses.splice(i, 1);
        }
        return Promise.resolve({ count: before - expenses.length });
      }),
      groupBy: jest.fn(groupBy),
    },
    $transaction: jest.fn((cb: any) => cb(db)),
  };
  return db;
}

export function seed(db: any, row: Partial<Row>): Row {
  const now = new Date('2026-10-08T09:00:00.000Z');
  const r: Row = {
    id: row.id ?? `seed-${db.expenses.length + 1}`,
    businessId: 'r-1',
    categoryId: 'cat-rent',
    title: 'Rent',
    description: null,
    amount: dec(1000),
    currency: 'INR',
    expenseDate: D('2026-10-03'),
    paymentMethod: 'bank_transfer',
    vendorName: null,
    vendorContact: null,
    receiptUrl: null,
    receiptNumber: null,
    taxAmount: null,
    taxPercentage: null,
    isRecurring: false,
    recurringFrequency: null,
    recurringEndDate: null,
    recurringSourceId: null,
    tags: [],
    status: 'pending',
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
    pendingApprover: 'manager_or_owner',
    paidBy: null,
    paidAt: null,
    notes: null,
    createdBy: 'u-asha',
    createdAt: now,
    updatedAt: now,
    ...row,
  };
  db.expenses.push(r);
  return r;
}

export const service = (db: any) => new ExpenseService(db);
export const codeOf = (e: any) => e?.getResponse?.()?.code;
