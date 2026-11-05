/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built prisma mocks are untyped */
import { Prisma } from '@prisma/client';
import {
  DUES_REMINDER_DEFAULTS,
  type DuesReminderSettings,
} from '@ocopus/domain';
import { receivableSummary, type ReceivableSummary } from 'src/lib/receivables';
import { ZERO } from 'src/lib/inventory';
import {
  daysLate,
  isReminderDue,
  lastRemindedAt,
  loadReminderSettings,
  matchesFilter,
  zeroSummary,
} from './reminder-state';

/**
 * RX-69 reminder state. The "due for a reminder" rule is: the oldest
 * unpaid bill is at least `overdueDays` past its due date, and nobody
 * reminded the customer in the last 7 days. Boundaries are exact (whole
 * business days; a 7-day gap measured in milliseconds).
 */

const D = (v: string | number) => new Prisma.Decimal(v);
const TODAY = '2026-11-05';
const NOW = new Date('2026-11-05T06:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const settings: DuesReminderSettings = {
  ...DUES_REMINDER_DEFAULTS,
  enabled: true,
  overdueDays: 7,
};

/** A customer with one unpaid on-account bill due on `dueDate`. */
function owing(dueDate: string, amount = '1000'): ReceivableSummary {
  return receivableSummary({
    invoices: [
      {
        orderId: 'o-1',
        label: 'INV2627/000001',
        docDate: '2026-09-01',
        dueDate,
        charged: D(amount),
        refunded: ZERO,
        allocated: ZERO,
      },
    ],
    received: ZERO,
    advances: ZERO,
    today: TODAY,
  });
}

describe('daysLate', () => {
  it('counts whole days the oldest unpaid bill is past due', () => {
    expect(daysLate(owing('2026-10-29'), TODAY)).toBe(7);
    expect(daysLate(owing('2026-11-04'), TODAY)).toBe(1);
  });
  it('is 0 when nothing is overdue (not yet due, due today, or nothing owed)', () => {
    expect(daysLate(owing('2026-11-30'), TODAY)).toBe(0);
    expect(daysLate(owing(TODAY), TODAY)).toBe(0);
    expect(daysLate(zeroSummary(TODAY), TODAY)).toBe(0);
  });
});

describe('isReminderDue boundaries', () => {
  it('exactly overdueDays late → due; one day less → not', () => {
    expect(isReminderDue(settings, owing('2026-10-29'), null, TODAY, NOW)).toBe(
      true,
    );
    expect(isReminderDue(settings, owing('2026-10-30'), null, TODAY, NOW)).toBe(
      false,
    );
    expect(
      isReminderDue(
        { ...settings, overdueDays: 30 },
        owing('2026-10-06'),
        null,
        TODAY,
        NOW,
      ),
    ).toBe(true);
    expect(
      isReminderDue(
        { ...settings, overdueDays: 30 },
        owing('2026-10-07'),
        null,
        TODAY,
        NOW,
      ),
    ).toBe(false);
  });

  it('last reminder 6d23h ago → not due; exactly 7d → due', () => {
    const late = owing('2026-10-01');
    expect(
      isReminderDue(
        settings,
        late,
        new Date(NOW.getTime() - (6 * DAY + 23 * HOUR)),
        TODAY,
        NOW,
      ),
    ).toBe(false);
    expect(
      isReminderDue(
        settings,
        late,
        new Date(NOW.getTime() - 7 * DAY + 1),
        TODAY,
        NOW,
      ),
    ).toBe(false);
    expect(
      isReminderDue(
        settings,
        late,
        new Date(NOW.getTime() - 7 * DAY),
        TODAY,
        NOW,
      ),
    ).toBe(true);
    expect(
      isReminderDue(
        settings,
        late,
        new Date(NOW.getTime() - 30 * DAY),
        TODAY,
        NOW,
      ),
    ).toBe(true);
  });

  it('a paid-up customer is never due, however long ago the last reminder', () => {
    expect(isReminderDue(settings, zeroSummary(TODAY), null, TODAY, NOW)).toBe(
      false,
    );
  });

  // An overdue bill fully covered by an advance nobody applied yet
  // (balance 0, overdue 1000) is not due: nothing is owed.
  it('nets advances: overdue but balance <= 0 is not due', () => {
    const covered = receivableSummary({
      invoices: [
        {
          orderId: 'o-1',
          label: 'INV2627/000001',
          docDate: '2026-09-01',
          dueDate: '2026-10-01',
          charged: D('1000'),
          refunded: ZERO,
          allocated: ZERO,
        },
      ],
      received: D('1000'),
      advances: D('1000'),
      today: TODAY,
    });
    expect(covered.balance.toFixed(2)).toBe('0.00');
    expect(covered.overdue.toFixed(2)).toBe('1000.00');
    expect(isReminderDue(settings, covered, null, TODAY, NOW)).toBe(false);
  });
});

describe('matchesFilter', () => {
  const late = owing('2026-10-01');
  const credit = receivableSummary({
    invoices: [],
    received: D(200),
    advances: D(200),
    today: TODAY,
  });

  it("'remind' follows the due flag only", () => {
    expect(matchesFilter('remind', late, true)).toBe(true);
    expect(matchesFilter('remind', late, false)).toBe(false);
    expect(matchesFilter('remind', zeroSummary(TODAY), true)).toBe(true);
  });

  it('the other filters still read the figures', () => {
    expect(matchesFilter('owing', late, false)).toBe(true);
    expect(matchesFilter('overdue', late, false)).toBe(true);
    expect(matchesFilter('overdue', owing('2026-11-30'), false)).toBe(false);
    expect(matchesFilter('credit', credit, false)).toBe(true);
    expect(matchesFilter('credit', late, false)).toBe(false);
  });
});

describe('lastRemindedAt / loadReminderSettings', () => {
  it('reads counted statuses only, scoped by business; no ids → no query', async () => {
    const at = new Date('2026-11-01T00:00:00Z');
    const db = {
      receivableReminder: {
        groupBy: jest.fn(async (..._a: any[]) => [
          { customerId: 'c-1', _max: { createdAt: at } },
          { customerId: 'c-2', _max: { createdAt: null } },
        ]),
      },
      receivableReminderSettings: { findUnique: jest.fn() },
    };
    const m = await lastRemindedAt({ db: db as any, businessId: 'b-1' }, [
      'c-1',
      'c-2',
    ]);
    expect([...m.entries()]).toEqual([['c-1', at]]);
    const args = db.receivableReminder.groupBy.mock.calls[0][0];
    expect(args.where).toEqual({
      businessId: 'b-1',
      customerId: { in: ['c-1', 'c-2'] },
      status: { in: ['pending', 'sent', 'suppressed'] },
    });
    expect(
      await lastRemindedAt({ db: db as any, businessId: 'b-1' }, []),
    ).toEqual(new Map());
    expect(db.receivableReminder.groupBy).toHaveBeenCalledTimes(1);
  });

  it('no settings row → defaults (off) and version 0', async () => {
    const db = {
      receivableReminderSettings: {
        findUnique: jest.fn(async (..._a: any[]) => null),
      },
    };
    expect(
      await loadReminderSettings({ db: db as any, businessId: 'b-1' }),
    ).toEqual({
      ...DUES_REMINDER_DEFAULTS,
      version: 0,
    });
    expect(db.receivableReminderSettings.findUnique.mock.calls[0][0]).toEqual({
      where: { businessId: 'b-1' },
    });
  });
});
