import { formatDate, type AlterationTicket } from '@ocopus/client-core';
import {
  isAlterationServiceCode,
  type AlterationStatus,
  type AlterationWorkKind,
} from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/** RX-49: the words and tones of alteration tickets. */

const STATUS: Record<AlterationStatus, () => string> = {
  received: m.orders_alt_status_received,
  in_progress: m.orders_alt_status_in_progress,
  ready: m.orders_alt_status_ready,
  collected: m.orders_alt_status_collected,
  cancelled: m.orders_alt_status_cancelled,
};

export function alterationStatusLabel(status: string): string {
  return STATUS[status as AlterationStatus]?.() ?? status;
}

export function alterationStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'ready':
      return 'success';
    case 'in_progress':
      return 'info';
    case 'cancelled':
      return 'destructive';
    default:
      return 'neutral';
  }
}

const WORK: Record<AlterationWorkKind, () => string> = {
  hem: m.orders_alt_work_hem,
  taper: m.orders_alt_work_taper,
  sleeves: m.orders_alt_work_sleeves,
  waist: m.orders_alt_work_waist,
  length: m.orders_alt_work_length,
  fitting: m.orders_alt_work_fitting,
  buttons: m.orders_alt_work_buttons,
  zip: m.orders_alt_work_zip,
  other: m.orders_alt_work_other,
};

export function workLabel(kind: string): string {
  return WORK[kind as AlterationWorkKind]?.() ?? kind;
}

/** English work words, for the printed slip (slips stay English, D1). */
const WORK_EN: Record<AlterationWorkKind, string> = {
  hem: 'Hem',
  taper: 'Taper',
  sleeves: 'Sleeves',
  waist: 'Waist',
  length: 'Length',
  fitting: 'Fitting',
  buttons: 'Buttons',
  zip: 'Zip',
  other: 'Other',
};

export function workLabelEn(kind: string): string {
  return WORK_EN[kind as AlterationWorkKind] ?? kind;
}

/** `31 Oct 2026` for a business-calendar date (YYYY-MM-DD), in the UI's language. */
export function dueDateLabel(date: string): string {
  return formatDate(`${date}T00:00:00.000Z`, { timeZone: 'UTC' });
}

/** `Fri 31 Oct`, English, for the printed slip (slips stay English, D1). */
export function dueDateLabelEn(date: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${date}T00:00:00.000Z`));
}

/** The due chip of an open ticket: overdue, today, or the date. */
export function dueChip(ticket: Pick<AlterationTicket, 'dueBucket' | 'dueDate'>): {
  label: string;
  tone: BadgeTone;
} {
  if (ticket.dueBucket === 'overdue')
    return { label: m.orders_alt_due_overdue(), tone: 'destructive' };
  if (ticket.dueBucket === 'today') return { label: m.orders_alt_due_today(), tone: 'warning' };
  return { label: m.orders_alt_due_on({ date: dueDateLabel(ticket.dueDate) }), tone: 'neutral' };
}

/** How the ready message went, for staff. */
export function notifyResultLabel(
  ticket: Pick<AlterationTicket, 'notifyResult' | 'notifyCustomer'>,
): string | null {
  const r = ticket.notifyResult;
  if (!r) return ticket.notifyCustomer ? m.orders_alt_notify_pending() : null;
  const known = NOTIFY_RESULT_LABELS.get(r);
  if (known) return known();
  if (/(^|\+)(sms|whatsapp|email)/.test(r)) return m.orders_alt_notify_sent();
  return m.orders_alt_notify_off();
}

/** The non-channel results, each with its staff label. */
const NOTIFY_RESULT_LABELS = new Map<string, () => string>([
  ['declined', () => m.orders_alt_notify_declined()],
  ['off', () => m.orders_alt_notify_off()],
  ['no-contact', () => m.orders_alt_notify_no_contact()],
  ['no-customer', () => m.orders_alt_notify_no_contact()],
  ['opted-out', () => m.orders_alt_notify_opted_out()],
  ['failed', () => m.orders_alt_notify_failed()],
]);

/** The next board move from a status (the card's one-tap action), or null. */
export function nextMove(status: string): { to: 'in_progress' | 'ready'; label: string } | null {
  if (status === 'received') return { to: 'in_progress', label: m.orders_alt_move_start() };
  if (status === 'in_progress') return { to: 'ready', label: m.orders_alt_move_ready() };
  return null;
}

export const NOTIFY_LANGUAGES = ['en', 'hi', 'mr'] as const;

export function languageLabel(l: (typeof NOTIFY_LANGUAGES)[number]): string {
  return l === 'hi'
    ? m.orders_alt_lang_hi()
    : l === 'mr'
      ? m.orders_alt_lang_mr()
      : m.orders_alt_lang_en();
}

/** `2026-10-30`: today + `days` on the business's calendar. */
export function businessDatePlus(timezone: string, days: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The catalog's alteration services (SAC 9987/9988, available) as charge choices. */
export function alterationServiceItems(
  items: readonly {
    id: string;
    name: string;
    taxCode?: string | null;
    isAvailable: boolean;
    priceMinor: bigint;
  }[],
  priceLabel: (minor: bigint) => string,
): { id: string; name: string; priceLabel: string }[] {
  return items
    .filter((i) => i.isAvailable && isAlterationServiceCode(i.taxCode))
    .map((i) => ({ id: i.id, name: i.name, priceLabel: priceLabel(i.priceMinor) }));
}
