import { formatDateTime, formatMoney, type ExpenseRow } from '@ocopus/client-core';
import { toneOfColor, type ChartTone } from '@ocopus/ui/charts';
import type { BadgeTone } from '@ocopus/ui';
import type { StatusStep } from '@ocopus/ui';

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
      return { label: 'Pending', tone: 'warning' };
    case 'approved':
      return { label: 'Approved', tone: 'info' };
    case 'paid':
      return { label: 'Paid', tone: 'success' };
    case 'rejected':
      return { label: 'Rejected', tone: 'destructive' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

export const EXPENSE_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
  other: 'Other',
};
export const expenseMethodLabel = (m: string) => EXPENSE_METHOD_LABELS[m] ?? 'Other';

export const FREQUENCY_LABELS: Record<string, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
};

/** Short date of a key without any zone shift: "31 Mar" (same year) or "31 Mar 2027". */
export function keyShort(key: string, today: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  }).format(d);
}

/** "Recurring · Monthly · until 31 Mar" for a template. */
export function repeatLabel(e: ExpenseRow, today: string): string | null {
  if (!e.isRecurring || !e.recurringFrequency) return null;
  const freq = FREQUENCY_LABELS[e.recurringFrequency] ?? e.recurringFrequency;
  return e.recurringEndDate
    ? `Repeats ${freq.toLowerCase()} · until ${keyShort(e.recurringEndDate, today)}`
    : `Repeats ${freq.toLowerCase()}`;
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
export function compareHint(before: number, currency: string, vs: string): string {
  return `${formatMoney(before, currency)} ${vs}`;
}

/** Who a pending expense waits for (D8): "Waiting for an owner". */
export function waitingLabel(e: Pick<ExpenseRow, 'status' | 'pendingApprover'>): string | null {
  if (e.status !== 'pending') return null;
  return e.pendingApprover === 'owner' ? 'Waiting for an owner' : 'Waiting for a manager or owner';
}

/** The status timeline (Mercury): added → approved/rejected → paid, or waiting. */
export function expenseTimeline(e: ExpenseRow, timeZone: string): StatusStep[] {
  const at = (iso: string | null | undefined) => (iso ? formatDateTime(iso, { timeZone }) : '');
  const by = (name: string | null | undefined) => (name ? ` by ${name}` : '');
  const steps: StatusStep[] = [
    {
      id: 'added',
      label: e.recurringSourceId ? 'Added automatically' : 'Added',
      detail: `${at(e.createdAt)}${e.recurringSourceId ? ' from a repeating expense' : by(e.createdBy.name)}`,
      at: e.createdAt,
      tone: 'done',
    },
  ];
  if (e.status === 'pending') {
    steps.push({
      id: 'waiting',
      label: waitingLabel(e) ?? 'Waiting for approval',
      tone: 'waiting',
    });
  } else if (e.status === 'rejected') {
    steps.push({
      id: 'rejected',
      label: e.rejectionReason ? `Rejected: ${e.rejectionReason}` : 'Rejected',
      detail: `${at(e.approvedAt)}${by(e.approvedBy?.name)}`,
      at: e.approvedAt,
      tone: 'destructive',
    });
  } else {
    const self = e.approvedBy?.id === e.createdBy.id;
    steps.push({
      id: 'approved',
      label: self ? 'Approved when added' : 'Approved',
      detail: `${at(e.approvedAt)}${by(e.approvedBy?.name)}`,
      at: e.approvedAt,
      tone: 'success',
    });
    steps.push(
      e.status === 'paid'
        ? {
            id: 'paid',
            label: 'Marked paid',
            detail: `${at(e.paidAt)}${by(e.paidBy?.name)}`,
            at: e.paidAt,
            tone: 'success',
          }
        : { id: 'unpaid', label: 'Not paid yet', tone: 'waiting' },
    );
  }
  return steps;
}
