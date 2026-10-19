import { formatDateTime, formatMoney, uiDateLocale, type ExpenseRow } from '@ocopus/client-core';
import { toneOfColor, type ChartTone } from '@ocopus/ui/charts';
import type { BadgeTone } from '@ocopus/ui';
import type { StatusStep } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/**
 * Display helpers for expenses (finance-brief §5.3). Every amount is a server
 * figure; these only word and format it.
 */

export interface ExpenseStatusView {
  readonly label: string;
  readonly tone: BadgeTone;
}

export function expenseStatus(status: string): ExpenseStatusView {
  switch (status) {
    case 'pending':
      return { label: m.finance_expense_status_pending(), tone: 'warning' };
    case 'approved':
      return { label: m.finance_expense_status_approved(), tone: 'info' };
    case 'paid':
      return { label: m.finance_expense_status_paid(), tone: 'success' };
    case 'rejected':
      return { label: m.finance_expense_status_rejected(), tone: 'destructive' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

/** Expense payment method words; call the function at render time. */
export const EXPENSE_METHOD_LABELS: Record<string, () => string> = {
  cash: m.finance_method_cash,
  card: m.finance_method_card,
  upi: m.finance_method_upi,
  bank_transfer: m.finance_method_bank_transfer,
  cheque: m.finance_method_cheque,
  other: m.finance_method_other,
};
export const expenseMethodLabel = (method: string) =>
  (EXPENSE_METHOD_LABELS[method] ?? m.finance_method_other)();

/** Repeat frequency words; call the function at render time. */
export const FREQUENCY_LABELS: Record<string, () => string> = {
  daily: m.finance_freq_daily,
  weekly: m.finance_freq_weekly,
  monthly: m.finance_freq_monthly,
  yearly: m.finance_freq_yearly,
};

const REPEAT_LABELS: Record<string, () => string> = {
  daily: m.finance_repeat_daily,
  weekly: m.finance_repeat_weekly,
  monthly: m.finance_repeat_monthly,
  yearly: m.finance_repeat_yearly,
};

/** Short date of a key without any zone shift: "31 Mar" (same year) or "31 Mar 2027". */
export function keyShort(key: string, today: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  return new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  }).format(d);
}

/** "Recurring · Monthly · until 31 Mar" for a template. */
export function repeatLabel(e: ExpenseRow, today: string): string | null {
  if (!e.isRecurring || !e.recurringFrequency) return null;
  const repeat = REPEAT_LABELS[e.recurringFrequency]?.() ?? e.recurringFrequency;
  return e.recurringEndDate
    ? m.finance_repeat_until({ repeat, date: keyShort(e.recurringEndDate, today) })
    : repeat;
}

/**
 * A category's chart tone. Categories store `chart-1`…`chart-8`; an older
 * `#rrggbb` gets a stable tone from its id, so no raw colour is drawn.
 */
export function categoryTone(color: string | null | undefined, id: string): ChartTone {
  const t = toneOfColor(color);
  if (t) return t;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return ((h % 8) + 1) as ChartTone;
}

/**
 * The comparison period's own server figure, in words: "₹2,000.00 on 2 Oct".
 * No delta is computed here (every figure is a server aggregate); the
 * reader compares the two server figures.
 */
export function compareHint(
  before: number,
  currency: string,
  when: { on: string } | { in: string },
): string {
  const amount = formatMoney(before, currency);
  return 'on' in when
    ? m.finance_compare_on({ amount, date: when.on })
    : m.finance_compare_in({ amount, period: when.in });
}

/** Who a pending expense waits for (D8): "Waiting for an owner". */
export function waitingLabel(e: Pick<ExpenseRow, 'status' | 'pendingApprover'>): string | null {
  if (e.status !== 'pending') return null;
  return e.pendingApprover === 'owner' ? m.finance_waiting_owner() : m.finance_waiting_manager();
}

/** The status timeline (Mercury): added → approved/rejected → paid, or waiting. */
export function expenseTimeline(e: ExpenseRow, timeZone: string): StatusStep[] {
  const at = (iso: string | null | undefined) => (iso ? formatDateTime(iso, { timeZone }) : '');
  const by = (iso: string | null | undefined, name: string | null | undefined) =>
    name ? m.finance_timeline_at_by({ at: at(iso), name }) : at(iso);
  const steps: StatusStep[] = [
    {
      id: 'added',
      label: e.recurringSourceId ? m.finance_timeline_added_auto() : m.finance_timeline_added(),
      detail: e.recurringSourceId
        ? m.finance_timeline_from_repeat({ at: at(e.createdAt) })
        : by(e.createdAt, e.createdBy.name),
      at: e.createdAt,
      tone: 'done',
    },
  ];
  if (e.status === 'pending') {
    steps.push({
      id: 'waiting',
      label: waitingLabel(e) ?? m.finance_waiting_approval(),
      tone: 'waiting',
    });
  } else if (e.status === 'rejected') {
    steps.push({
      id: 'rejected',
      label: e.rejectionReason
        ? m.finance_timeline_rejected_reason({ reason: e.rejectionReason })
        : m.finance_expense_status_rejected(),
      detail: by(e.approvedAt, e.approvedBy?.name),
      at: e.approvedAt,
      tone: 'destructive',
    });
  } else {
    const self = e.approvedBy?.id === e.createdBy.id;
    steps.push({
      id: 'approved',
      label: self ? m.finance_timeline_approved_when_added() : m.finance_expense_status_approved(),
      detail: by(e.approvedAt, e.approvedBy?.name),
      at: e.approvedAt,
      tone: 'success',
    });
    steps.push(
      e.status === 'paid'
        ? {
            id: 'paid',
            label: m.finance_timeline_marked_paid(),
            detail: by(e.paidAt, e.paidBy?.name),
            at: e.paidAt,
            tone: 'success',
          }
        : { id: 'unpaid', label: m.finance_timeline_not_paid(), tone: 'waiting' },
    );
  }
  return steps;
}
