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
  restaurantId: string;
  title: string;
  categoryId: string;
  expenseDate: Date;
  createdAt: Date;
  isRecurring: boolean;
  recurringFrequency: string | null;
  recurringEndDate: Date | null;
  restaurant?: { settings: unknown };
  [k: string]: unknown;
}

interface FindFirstArgs {
  where: {
    restaurantId: string;
    title: string;
    categoryId: string;
    id: { not: string };
    expenseDate: { gt: Date; lte: Date };
  };
}

function makePrisma(rows: Row[]) {
  let seq = 0;
  return {
    expense: {
      findMany: jest.fn(() =>
        Promise.resolve(
          rows
            .filter((r) => r.isRecurring && r.recurringFrequency !== null)
            .map((r) => ({ ...r })),
        ),
      ),
      findFirst: jest.fn(({ where }: FindFirstArgs) =>
        Promise.resolve(
          rows.find(
            (r) =>
              r.restaurantId === where.restaurantId &&
              r.title === where.title &&
              r.categoryId === where.categoryId &&
              r.id !== where.id.not &&
              r.expenseDate > where.expenseDate.gt &&
              r.expenseDate <= where.expenseDate.lte,
          ) ?? null,
        ),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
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
    restaurantId: 'r-1',
    title: `Rent (${frequency})`,
    categoryId: 'cat-1',
    amount: 1000,
    expenseDate,
    createdAt: expenseDate,
    isRecurring: true,
    recurringFrequency: frequency,
    recurringEndDate: null,
    restaurant: { settings: { timezone: 'UTC' } },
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

describe('ExpenseSchedulerService (CAT-06)', () => {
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
      .filter((r) => r.id !== tpl.id && r.title === tpl.title)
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
});
