import { Logger } from '@nestjs/common';
import { ExpenseSchedulerService } from './expense-scheduler.service';
import { DistributedLock, setCronLockForTests } from 'src/lib/locks';

/**
 * CAT-06: recurring expenses were generated every other period (the previous
 * clone sat on the inclusive lower bound of the duplicate-check window) and the
 * template's own period was cloned (double-booking it). These tests run the
 * 1 AM cron once a day across months against an in-memory expense table.
 */

interface Row {
  id: string;
  businessId: string;
  title: string;
  categoryId: string;
  expenseDate: Date;
  createdAt: Date;
  isRecurring: boolean;
  recurringFrequency: string | null;
  recurringEndDate: Date | null;
  recurringSourceId?: string | null;
  status?: string;
  business?: { timezone: string; currency?: string };
  [k: string]: unknown;
}

interface FindFirstArgs {
  where: {
    businessId: string;
    recurringSourceId: string;
    expenseDate: { gt: Date; lte: Date };
  };
}

interface FindManyArgs {
  where: { status?: { not?: string } };
}

/**
 * In-memory expense table. `findMany` honours the template filter (including
 * the status exclusion), `findFirst` the (template, date) lookup, and
 * `create` the unique `(recurringSourceId, expenseDate)` constraint (P2002).
 */
function makePrisma(rows: Row[], creatorRole = 'staff', otherApprovers = 2) {
  let seq = 0;
  const db = {
    businessUser: {
      findFirst: jest.fn().mockResolvedValue({ role: creatorRole }),
      count: jest.fn().mockResolvedValue(otherApprovers),
    },
    expense: {
      findMany: jest.fn(({ where }: FindManyArgs) =>
        Promise.resolve(
          rows
            .filter(
              (r) =>
                r.isRecurring &&
                r.recurringFrequency !== null &&
                (where?.status?.not === undefined ||
                  (r.status ?? 'pending') !== where.status.not),
            )
            .map((r) => ({ ...r })),
        ),
      ),
      findFirst: jest.fn(({ where }: FindFirstArgs) =>
        Promise.resolve(
          rows.find(
            (r) =>
              r.businessId === where.businessId &&
              r.recurringSourceId === where.recurringSourceId &&
              r.expenseDate > where.expenseDate.gt &&
              r.expenseDate <= where.expenseDate.lte,
          ) ?? null,
        ),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        if (
          rows.some(
            (r) =>
              r.recurringSourceId &&
              r.recurringSourceId === data.recurringSourceId &&
              r.expenseDate.getTime() === data.expenseDate.getTime(),
          )
        ) {
          return Promise.reject(
            Object.assign(new Error('Unique constraint'), { code: 'P2002' }),
          );
        }
        const row: Row = {
          ...data,
          id: `clone-${++seq}`,
          createdAt: new Date(),
          recurringFrequency: null,
          recurringEndDate: null,
        };
        rows.push(row);
        return Promise.resolve(row);
      }),
    },
  };
  // RX-28: the copy and its accounting touch share one transaction.
  return Object.assign(db, {
    $transaction: jest.fn((fn: (tx: typeof db) => Promise<unknown>) => fn(db)),
  });
}

const utc = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d));
const iso = (d: Date) => d.toISOString().slice(0, 10);

function template(
  frequency: string,
  expenseDate: Date,
  extra: Partial<Row> = {},
): Row {
  return {
    id: `tpl-${frequency}`,
    businessId: 'r-1',
    title: `Rent (${frequency})`,
    categoryId: 'cat-1',
    amount: 1000,
    expenseDate,
    createdAt: expenseDate,
    isRecurring: true,
    recurringFrequency: frequency,
    recurringEndDate: null,
    business: { timezone: 'UTC', currency: 'INR' },
    ...extra,
  };
}

async function runDaily(
  service: ExpenseSchedulerService,
  from: Date,
  days: number,
) {
  for (let i = 0; i < days; i++) {
    jest.setSystemTime(new Date(from.getTime() + i * 86_400_000 + 3_600_000));
    await service.processRecurringExpenses();
  }
}

describe('ExpenseSchedulerService (CAT-06, BE-FIN-15)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    setCronLockForTests(new DistributedLock(null));
  });

  afterAll(() => {
    setCronLockForTests(null);
    jest.restoreAllMocks();
  });

  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick'] }));
  afterEach(() => jest.useRealTimers());

  const clonesOf = (rows: Row[], tpl: Row) =>
    rows
      .filter((r) => r.recurringSourceId === tpl.id)
      .map((r) => iso(r.expenseDate))
      .sort();

  it('monthly: exactly one clone per month, none for the template month', async () => {
    const tpl = template('monthly', utc(2026, 1, 15));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 1, 15), 100); // Jan 15 → Apr 24

    expect(clonesOf(rows, tpl)).toEqual([
      '2026-02-15',
      '2026-03-15',
      '2026-04-15',
    ]);
  });

  it('weekly: one clone per week across 90 days', async () => {
    const tpl = template('weekly', utc(2026, 3, 2));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 3, 2), 90);

    const clones = clonesOf(rows, tpl);
    expect(clones).toHaveLength(12); // weeks 1..12 within days 0..89
    expect(clones[0]).toBe('2026-03-09');
    expect(clones).not.toContain('2026-03-02');
    expect(new Set(clones).size).toBe(clones.length);
  });

  it('daily: one clone per day after the template day', async () => {
    const tpl = template('daily', utc(2026, 5, 1));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 5, 1), 10); // May 1 → May 10

    expect(clonesOf(rows, tpl)).toEqual([
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
      '2026-05-06',
      '2026-05-07',
      '2026-05-08',
      '2026-05-09',
      '2026-05-10',
    ]);
  });

  it('is idempotent when the cron fires twice on the same day', async () => {
    const tpl = template('monthly', utc(2026, 1, 10));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 12, 1)));
    await service.processRecurringExpenses();
    await service.processRecurringExpenses();

    expect(clonesOf(rows, tpl)).toEqual(['2026-02-10']);
  });

  it('clamps month-end templates instead of drifting into the next month', async () => {
    const tpl = template('monthly', utc(2026, 1, 31));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 1, 31), 95); // → early May

    expect(clonesOf(rows, tpl)).toEqual([
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });

  it('anchors on expenseDate, not createdAt', async () => {
    // Backdated: entered on Mar 20 for Mar 1.
    const tpl = template('monthly', utc(2026, 3, 1), {
      createdAt: utc(2026, 3, 20),
    });
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 3, 20), 30); // → Apr 18

    expect(clonesOf(rows, tpl)).toEqual(['2026-04-01']);
  });

  it('stops after recurringEndDate', async () => {
    const tpl = template('monthly', utc(2026, 1, 5), {
      recurringEndDate: utc(2026, 2, 20),
    });
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 1, 5), 70);

    expect(clonesOf(rows, tpl)).toEqual(['2026-02-05']);
  });
  it('BE-FIN-15: uses Restaurant.timezone (00:30 IST on the due date generates)', async () => {
    const tpl = template('monthly', utc(2026, 9, 10), {
      business: { timezone: 'Asia/Kolkata', currency: 'INR' },
    });
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    // 9 Oct 19:00 UTC = 10 Oct 00:30 IST: already the due date in Kolkata.
    jest.setSystemTime(new Date(Date.UTC(2026, 9, 9, 19, 0)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-10-10']);
  });

  it('BE-FIN-15: a same-title manual expense does not suppress the period', async () => {
    const tpl = template('monthly', utc(2026, 1, 10));
    const manual: Row = {
      ...tpl,
      id: 'manual-1',
      isRecurring: false,
      recurringFrequency: null,
      expenseDate: utc(2026, 2, 10),
    };
    const rows = [tpl, manual];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-02-10']);
  });

  it('BE-FIN-15: a renamed template does not generate the period twice', async () => {
    const tpl = template('monthly', utc(2026, 1, 10));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    tpl.title = 'Shop rent';
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-02-10']);
  });

  it('BE-FIN-15: a concurrent run that already added the period is a no-op (unique)', async () => {
    const tpl = template('monthly', utc(2026, 1, 10));
    const rows = [tpl];
    const prisma = makePrisma(rows);
    // The lookup misses (the other run commits between read and write).
    prisma.expense.findFirst.mockResolvedValueOnce(null);
    rows.push({
      ...tpl,
      id: 'other-run',
      isRecurring: false,
      recurringFrequency: null,
      recurringSourceId: tpl.id,
      expenseDate: utc(2026, 2, 10),
    });
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-02-10']);
    expect(prisma.expense.create).toHaveBeenCalledTimes(1);
  });

  it('BE-FIN-15: a rejected template generates nothing', async () => {
    const tpl = template('monthly', utc(2026, 1, 10), { status: 'rejected' });
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    await runDaily(service, utc(2026, 1, 10), 60);
    expect(clonesOf(rows, tpl)).toEqual([]);
  });

  it('a copy of an owner’s template is approved by that owner (D8)', async () => {
    const tpl = template('monthly', utc(2026, 1, 10), {
      status: 'approved',
      createdBy: 'u-owner',
    });
    const rows = [tpl];
    const prisma = makePrisma(rows, 'restaurant_owner');
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(prisma.expense.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'approved',
        approvedBy: 'u-owner',
        pendingApprover: null,
      }),
    });
  });

  it('a copy of a manager’s template waits for an owner', async () => {
    const tpl = template('monthly', utc(2026, 1, 10), { createdBy: 'u-ravi' });
    const rows = [tpl];
    const prisma = makePrisma(rows, 'manager', 1);
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(prisma.expense.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'pending',
        pendingApprover: 'owner',
      }),
    });
  });

  it('BE-FIN-15: a copy links to its template and starts pending', async () => {
    const tpl = template('monthly', utc(2026, 1, 10), { status: 'approved' });
    const rows = [tpl];
    const prisma = makePrisma(rows);
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(prisma.expense.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        recurringSourceId: tpl.id,
        status: 'pending',
        isRecurring: false,
        amount: 1000,
      }),
    });
  });
  it('a copy filed under an older anchor still counts for its period (no double copy)', async () => {
    // The D9 migration moved the template from 4 Oct (UTC) to 5 Oct (IST);
    // the old scheduler's November copy sits on 4 Nov.
    const tpl = template('monthly', utc(2026, 10, 5));
    const rows = [
      tpl,
      {
        ...tpl,
        id: 'old-copy',
        isRecurring: false,
        recurringFrequency: null,
        recurringSourceId: tpl.id,
        expenseDate: utc(2026, 11, 4),
      },
    ];
    const prisma = makePrisma(rows);
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 10, 10, 1)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-11-04']);
    expect(prisma.expense.create).not.toHaveBeenCalled();
  });

  it('a skipped cron day is caught up on the next run', async () => {
    const tpl = template('daily', utc(2026, 5, 1));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 4, 2, 1)));
    await service.processRecurringExpenses();
    // 3 May never ran.
    jest.setSystemTime(new Date(Date.UTC(2026, 4, 4, 1)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual([
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
    ]);
  });

  it('does not back-fill a long-dormant template beyond the catch-up window', async () => {
    const tpl = template('monthly', utc(2025, 1, 10));
    const rows = [tpl];
    const service = new ExpenseSchedulerService(makePrisma(rows) as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 9, 12, 1)));
    await service.processRecurringExpenses();
    expect(clonesOf(rows, tpl)).toEqual(['2026-09-10', '2026-10-10']);
  });

  it('a copy takes the business currency, not the template’s legacy one', async () => {
    const tpl = template('monthly', utc(2026, 1, 10), {
      currency: 'INR',
      business: { timezone: 'UTC', currency: 'USD' },
    });
    const rows = [tpl];
    const prisma = makePrisma(rows);
    const service = new ExpenseSchedulerService(prisma as any);

    jest.setSystemTime(new Date(Date.UTC(2026, 1, 10, 1)));
    await service.processRecurringExpenses();
    expect(prisma.expense.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ currency: 'USD' }),
    });
  });
});
