import {
  DUES_REMINDER_COUNTED_STATUSES,
  DUES_REMINDER_GAP_DAYS,
  duesReminderSettingsOf,
  type DuesReminderSettings,
} from '@ocopus/domain';
import {
  daysBetween,
  receivableSummary,
  type ReceivableSummary,
} from 'src/lib/receivables';
import { ZERO } from 'src/lib/inventory';
import type { PrismaService } from 'src/modules/prisma';
import type { ReceivableFilter } from './dto/receivables.dto';

type Db = Pick<
  PrismaService,
  'receivableReminder' | 'receivableReminderSettings'
>;

/** The client and the business every reminder read is scoped to. */
export interface ReminderScope {
  db: Db;
  businessId: string;
}

/** A customer with nothing on account. */
export function zeroSummary(today: string): ReceivableSummary {
  return receivableSummary({
    invoices: [],
    received: ZERO,
    advances: ZERO,
    today,
  });
}

/** Days the oldest unpaid bill is past its due date (0 when nothing is late). */
export function daysLate(s: ReceivableSummary, today: string): number {
  if (!s.overdue.gt(0) || !s.oldestDue) return 0;
  return Math.max(0, daysBetween(s.oldestDue, today));
}

/**
 * Due for a reminder: a balance owed, something past due for at least the schedule's
 * `overdueDays`, and no reminder in the last {@link DUES_REMINDER_GAP_DAYS}
 * days (the schedule's rule; shown on Receivables even with it off).
 */
export function isReminderDue(
  settings: DuesReminderSettings,
  s: ReceivableSummary,
  lastSent: Date | null,
  today: string,
  now: Date = new Date(),
): boolean {
  // An advance can cover a late bill: only a customer who owes is reminded.
  if (!s.balance.gt(0)) return false;
  if (daysLate(s, today) < settings.overdueDays) return false;
  return (
    !lastSent ||
    now.getTime() - lastSent.getTime() >= DUES_REMINDER_GAP_DAYS * 86_400_000
  );
}

export function matchesFilter(
  filter: ReceivableFilter,
  s: ReceivableSummary,
  remindDue: boolean,
): boolean {
  switch (filter) {
    case 'owing':
      return s.balance.gt(0);
    case 'overdue':
      return s.overdue.gt(0);
    case 'credit':
      return s.balance.lt(0);
    case 'remind':
      return remindDue;
    default:
      return true;
  }
}

/** When each customer was last reminded (counted statuses only). */
export async function lastRemindedAt(
  { db, businessId }: ReminderScope,
  customerIds: readonly string[],
): Promise<Map<string, Date>> {
  if (!customerIds.length) return new Map();
  const rows = await db.receivableReminder.groupBy({
    by: ['customerId'],
    where: {
      businessId,
      customerId: { in: [...customerIds] },
      status: { in: [...DUES_REMINDER_COUNTED_STATUSES] },
    },
    _max: { createdAt: true },
  });
  return new Map(
    rows
      .filter((r) => r._max.createdAt)
      .map((r) => [r.customerId, r._max.createdAt]),
  );
}

export async function loadReminderSettings({
  db,
  businessId,
}: ReminderScope): Promise<DuesReminderSettings & { version: number }> {
  const row = await db.receivableReminderSettings.findUnique({
    where: { businessId },
  });
  return { ...duesReminderSettingsOf(row), version: row?.version ?? 0 };
}

/** A customer's summary and the business day it is read on. */
export interface SummaryOn {
  s: ReceivableSummary;
  today: string;
}

/** What a Receivables row shows about reminders. */
export interface CustomerReminderState {
  lastRemindedAt: Date | null;
  remindDue: boolean;
}

/** The schedule and last-reminded reads the Receivables list needs. */
export async function reminderStateOf(scope: ReminderScope) {
  const settings = await loadReminderSettings(scope);
  const isDue = (s: ReceivableSummary, last: Date | null, today: string) =>
    isReminderDue(settings, s, last, today);
  return {
    settings,
    lastSent: (ids: readonly string[]) => lastRemindedAt(scope, ids),
    isDue,
    /** One row's state from the {@link lastSent} map. */
    reminderOf: (
      last: ReadonlyMap<string, Date>,
      customerId: string,
      at: SummaryOn,
    ): CustomerReminderState => {
      const lastRemindedAt = last.get(customerId) ?? null;
      return {
        lastRemindedAt,
        remindDue: isDue(at.s, lastRemindedAt, at.today),
      };
    },
  };
}

/** One customer's reminder state (the customer page). */
export async function customerReminder(
  scope: ReminderScope,
  customerId: string,
  at: SummaryOn,
): Promise<CustomerReminderState> {
  const reminding = await reminderStateOf(scope);
  const last = await reminding.lastSent([customerId]);
  return reminding.reminderOf(last, customerId, at);
}
