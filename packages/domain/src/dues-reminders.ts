/**
 * Dues reminders (RX-69, retail-erp-plan §6 M2b, §9 K1): a customer who owes
 * on account gets a link to their statement, sent by hand from Receivables
 * or by the business's schedule. Pure and browser-safe: the API enforces
 * every rule here, the web reads them to explain the settings.
 *
 * - The **schedule** is off until the business turns it on. It reminds a
 *   customer whose oldest unpaid bill is at least `overdueDays` past its due
 *   date, at most once in {@link DUES_REMINDER_GAP_DAYS} days (a reminder by
 *   hand counts), and never inside the quiet hours on the business clock.
 * - The **statement link** is a bearer token (only its SHA-256 is stored)
 *   that expires after `linkDays` and stops answering once the balance is
 *   cleared. A new reminder replaces the customer's earlier link.
 * - **Channels**: email now; SMS and WhatsApp only where this deployment's
 *   DLT / Meta template flags are on (`guest-notify.ts`).
 */

import { USER_ROLES } from './roles';

export const DUES_REMINDER_CHANNELS = ['email', 'sms', 'whatsapp'] as const;
export type DuesReminderChannel = (typeof DUES_REMINDER_CHANNELS)[number];

/** `manual` (someone pressed Send) or `scheduled` (the business's schedule). */
export const DUES_REMINDER_TRIGGERS = ['manual', 'scheduled'] as const;
export type DuesReminderTrigger = (typeof DUES_REMINDER_TRIGGERS)[number];

/**
 * How one reminder went: `sent` (at least one channel took it), `suppressed`
 * (email delivery is off in this deployment), `failed` (every channel tried
 * threw), `no_contact` (no usable email or phone on the chosen channels),
 * `opted_out` (the customer unsubscribed from every chosen channel), or
 * `pending` while it is being sent.
 */
export const DUES_REMINDER_STATUSES = [
  'pending',
  'sent',
  'suppressed',
  'failed',
  'no_contact',
  'opted_out',
] as const;
export type DuesReminderStatus = (typeof DUES_REMINDER_STATUSES)[number];

/** Statuses that count as "reminded" for the once-a-week rule. */
export const DUES_REMINDER_COUNTED_STATUSES: readonly DuesReminderStatus[] = [
  'pending',
  'sent',
  'suppressed',
];

/** At most one reminder per customer in this many days (by hand or scheduled). */
export const DUES_REMINDER_GAP_DAYS = 7;
/** A reminder by hand to the same customer again within this many minutes is skipped (double send). */
export const DUES_REMINDER_MANUAL_COOLDOWN_MINUTES = 60;
/** Most customers in one bulk send. */
export const DUES_REMINDER_BULK_MAX = 100;

export const DUES_REMINDER_LIMITS = {
  overdueDays: { min: 1, max: 365 },
  linkDays: { min: 1, max: 60 },
} as const;

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isDuesReminderTime(v: unknown): v is string {
  return typeof v === 'string' && HH_MM.test(v);
}

/** One business's schedule (`receivable_reminder_settings`). */
export interface DuesReminderSettings {
  enabled: boolean;
  /** Days past the due date of the oldest unpaid bill before the first reminder. */
  overdueDays: number;
  /** `HH:mm` on the business clock: no scheduled reminder from here… */
  quietStart: string;
  /** …until here (may wrap past midnight). */
  quietEnd: string;
  /** The channels the schedule uses (each still needs this deployment's flag). */
  channels: DuesReminderChannel[];
  /** How long a statement link opens for. */
  linkDays: number;
}

export const DUES_REMINDER_DEFAULTS: Readonly<DuesReminderSettings> = {
  enabled: false,
  overdueDays: 7,
  quietStart: '21:00',
  quietEnd: '09:00',
  channels: ['email'],
  linkDays: 14,
};

const clampInt = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;

/** The lenient reader: anything missing or malformed is the default. */
export function duesReminderSettingsOf(raw: unknown): DuesReminderSettings {
  const r = (raw ?? {}) as Partial<Record<keyof DuesReminderSettings, unknown>>;
  const d = DUES_REMINDER_DEFAULTS;
  const channels = Array.isArray(r.channels)
    ? DUES_REMINDER_CHANNELS.filter((c) => (r.channels as unknown[]).includes(c))
    : [...d.channels];
  return {
    enabled: r.enabled === true,
    overdueDays: clampInt(
      r.overdueDays,
      DUES_REMINDER_LIMITS.overdueDays.min,
      DUES_REMINDER_LIMITS.overdueDays.max,
      d.overdueDays,
    ),
    quietStart: isDuesReminderTime(r.quietStart) ? r.quietStart : d.quietStart,
    quietEnd: isDuesReminderTime(r.quietEnd) ? r.quietEnd : d.quietEnd,
    channels,
    linkDays: clampInt(
      r.linkDays,
      DUES_REMINDER_LIMITS.linkDays.min,
      DUES_REMINDER_LIMITS.linkDays.max,
      d.linkDays,
    ),
  };
}

const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * True when `minuteOfDay` (0–1439, business clock) is inside the quiet
 * window `[start, end)`. A window may wrap midnight (21:00–09:00); start ==
 * end means no quiet hours.
 */
export function isQuietHour(minuteOfDay: number, quietStart: string, quietEnd: string): boolean {
  const s = minutesOf(quietStart);
  const e = minutesOf(quietEnd);
  if (s === e) return false;
  return s < e ? minuteOfDay >= s && minuteOfDay < e : minuteOfDay >= s || minuteOfDay < e;
}

/**
 * The ISO week of a business date (`2026-W45`): the scheduled reminder's
 * idempotency key, so two instances (or two ticks) never send a customer
 * two scheduled reminders in one week.
 */
export function duesReminderWeekKey(day: string): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const year = d.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.ceil(((d.getTime() - jan1) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const REMINDER_SENDERS: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

/** Send a reminder by hand: the bookkeeping roles (MANAGER+ and ACCOUNTANT), never STAFF. */
export function canSendDuesReminders(role: string | null | undefined): boolean {
  return !!role && REMINDER_SENDERS.includes(role);
}

/** Change the schedule: MANAGER and above. */
export function canManageDuesReminders(role: string | null | undefined): boolean {
  return !!role && role !== USER_ROLES.ACCOUNTANT && REMINDER_SENDERS.includes(role);
}

/** The guest-domain short link prefix for a statement (`/s/<token>`). */
export const STATEMENT_LINK_SHORT_PREFIX = 's';
