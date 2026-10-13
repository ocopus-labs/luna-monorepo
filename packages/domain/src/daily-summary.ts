import { canSeeRevenue, USER_ROLES, type UserRole } from './roles';
import type { FeatureTier } from './feature-registry';

/**
 * The owner's daily summary (restroiq-gaps-brief §1, WA-02..WA-09): one
 * message a business day with yesterday's sales, orders, top items, how the
 * money came in, the cash drawer and low stock. WhatsApp on Starter and up
 * (`daily-summary`), email on every plan (`daily-summary-email`). Shared by
 * the API (settings reader, caps, role rule, templates) and the web app
 * (labels, notice text).
 *
 * Money figures in it reach owners, managers and the accountant only
 * (`canReceiveDailySummary`), and the server checks that again for every
 * recipient at send time: a demoted or removed member is skipped.
 */

/** The message's sections, in message order (D-WA-5: every one the plan has). */
export const DAILY_SUMMARY_SECTIONS = [
  'sales',
  'orders',
  'top_items',
  'payments',
  'cash',
  'low_stock',
] as const;
export type DailySummarySection = (typeof DAILY_SUMMARY_SECTIONS)[number];

export const DAILY_SUMMARY_SECTION_INFO: Readonly<
  Record<DailySummarySection, { label: string; description: string }>
> = {
  sales: {
    label: 'Net sales',
    description: 'Net of refunds, against the same day last week. App orders shown apart.',
  },
  orders: { label: 'Orders', description: 'Orders, average bill and cancellations.' },
  top_items: { label: 'Top items', description: 'The three best sellers by quantity.' },
  payments: { label: 'Payments', description: 'How the money came in: UPI, cash, card.' },
  cash: { label: 'Cash drawer', description: 'Short, over or balanced, from the drawers closed that day.' },
  low_stock: { label: 'Low stock', description: 'Items running low or out.' },
};

/** Sections that need a feature on: low stock reads inventory (Growth). */
export const DAILY_SUMMARY_SECTION_FEATURE: Readonly<Partial<Record<DailySummarySection, string>>> = {
  low_stock: 'inventory',
};

export const DAILY_SUMMARY_DEFAULT_SEND_AT = '09:00';
/** The send-time picker steps (minutes). The scheduler runs every 5. */
export const DAILY_SUMMARY_SEND_AT_STEP = 15;
const SEND_AT = /^([01]\d|2[0-3]):(00|15|30|45)$/;

export function isDailySummarySendAt(v: unknown): v is string {
  return typeof v === 'string' && SEND_AT.test(v);
}

/** `restaurants.settings.notifications.dailySummary`. */
export interface DailySummarySettings {
  enabled: boolean;
  /** `HH:mm` on the business clock, 15-minute steps. */
  sendAt: string;
  sections: DailySummarySection[];
}

export const DAILY_SUMMARY_DEFAULTS: Readonly<DailySummarySettings> = {
  enabled: false,
  sendAt: DAILY_SUMMARY_DEFAULT_SEND_AT,
  sections: [...DAILY_SUMMARY_SECTIONS],
};

/**
 * The lenient reader every caller uses: anything missing or malformed is the
 * default, unknown sections are dropped and the rest are put in message order.
 */
export function dailySummarySettingsOf(settings: unknown): DailySummarySettings {
  const raw = (settings as { notifications?: { dailySummary?: unknown } } | null | undefined)
    ?.notifications?.dailySummary as Partial<Record<keyof DailySummarySettings, unknown>> | undefined;
  if (!raw || typeof raw !== 'object') {
    return { ...DAILY_SUMMARY_DEFAULTS, sections: [...DAILY_SUMMARY_DEFAULTS.sections] };
  }
  const sections = Array.isArray(raw.sections)
    ? DAILY_SUMMARY_SECTIONS.filter((s) => (raw.sections as unknown[]).includes(s))
    : [...DAILY_SUMMARY_SECTIONS];
  return {
    enabled: raw.enabled === true,
    sendAt: isDailySummarySendAt(raw.sendAt) ? raw.sendAt : DAILY_SUMMARY_DEFAULT_SEND_AT,
    sections,
  };
}

export const NOTIFICATION_CHANNELS = ['whatsapp', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/**
 * `invited` (an owner or manager asked a member; the member adds their own
 * number) → `pending` (code sent to the member's number) → `active` →
 * `stopped` (STOP on WhatsApp, Stop in Account › Notifications, or the
 * member left). A WhatsApp number is only ever verified from its member's
 * own session. Removing deletes the row.
 */
export const NOTIFICATION_RECIPIENT_STATUSES = ['invited', 'pending', 'active', 'stopped'] as const;
export type NotificationRecipientStatus = (typeof NOTIFICATION_RECIPIENT_STATUSES)[number];

export const DAILY_SUMMARY_DELIVERY_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'read',
  'failed',
  'skipped',
] as const;
export type DailySummaryDeliveryStatus = (typeof DAILY_SUMMARY_DELIVERY_STATUSES)[number];

/** Why a delivery row was skipped (`daily_summary_deliveries.error`). */
export const DAILY_SUMMARY_SKIP_REASONS = [
  /** No longer MANAGER+ or ACCOUNTANT, or no longer a member (checked at send). */
  'role',
  /** The plan doesn't include WhatsApp summaries any more. */
  'plan',
  /** The recipient stopped the summaries. */
  'stopped',
  /** The business marks that weekday as closed. */
  'closed_day',
  /** The summary is switched off. */
  'disabled',
  /** Meta's messaging limit for the day; the email copy went instead (R1). */
  'limit',
] as const;
export type DailySummarySkipReason = (typeof DAILY_SUMMARY_SKIP_REASONS)[number];

/**
 * Active plus pending recipients per business, by plan (D-WA-2). Free gets
 * the summary by email only; Enterprise is custom, this is its default.
 */
export const DAILY_SUMMARY_RECIPIENT_CAPS: Readonly<Record<FeatureTier, number>> = {
  FREE: 2,
  STARTER: 2,
  GROWTH: 5,
  PRO: 10,
  ENTERPRISE: 25,
};

export const DAILY_SUMMARY_LIMITS = {
  /** Recipients waiting for their code, per business. */
  pendingMax: 5,
  /** A recipient of a member who left is deleted this long after they left. */
  leftRetentionDays: 30,
  /** WhatsApp webhook events are kept this long. */
  webhookRetentionDays: 90,
  /** A verification code is good for this long… */
  codeTtlMs: 10 * 60_000,
  /** …and this many wrong tries. */
  codeMaxAttempts: 5,
  /** Codes sent per recipient per rolling hour (the first send counts). */
  codeSendsPerHour: 3,
  /** "Send me a test", per member per business per business day. */
  testsPerDay: 3,
  /** A late rollup is waited for this long after the send time, then read live. */
  lateRollupGraceMs: 30 * 60_000,
} as const;

/**
 * Who may receive the summary (D-WA-3): MANAGER and above, and ACCOUNTANT,
 * the same rule as every other revenue figure. Never STAFF.
 */
export function canReceiveDailySummary(role: string | null | undefined): boolean {
  return canSeeRevenue(role);
}

/** The roles the recipient picker offers, highest first. */
export const DAILY_SUMMARY_RECIPIENT_ROLES: readonly UserRole[] = [
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

/**
 * The opt-in notice shown before "Send code" (§1.8). Verifying the code
 * records the opt-in with this version (DPDP, Meta's policy; D-WA-9).
 */
export const DAILY_SUMMARY_NOTICE_VERSION = 'ds-whatsapp-2026-10-12';
export const DAILY_SUMMARY_NOTICE_TEXT =
  "We'll send daily business summaries to this number on WhatsApp. Reply STOP any time.";
export const DAILY_SUMMARY_EMAIL_NOTICE_VERSION = 'ds-email-2026-10-12';

/** Inbound words that stop every summary to that number (case-insensitive, trimmed). */
export const WHATSAPP_STOP_KEYWORDS = ['STOP', 'UNSUBSCRIBE'] as const;

export function isWhatsappStopKeyword(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const word = text.trim().replace(/[.!]+$/, '').toUpperCase();
  return (WHATSAPP_STOP_KEYWORDS as readonly string[]).includes(word);
}

/**
 * The Meta templates (WA-01 registers them with exactly this text). Each
 * body line is its own variable because Meta forbids newlines inside one;
 * an empty or switched-off section renders "—".
 */
export const WHATSAPP_TEMPLATES = {
  dailySummary: {
    name: 'daily_summary_v1',
    category: 'utility',
    language: 'en',
    /** Body variables, in order. */
    params: [
      'business',
      'day',
      'sales',
      'orders',
      'top_items',
      'payments',
      'apps',
      'cash',
      'low_stock',
    ],
  },
  verify: {
    name: 'recipient_verify_v1',
    category: 'authentication',
    language: 'en',
    params: ['code'],
  },
  paused: {
    name: 'summary_paused_v1',
    category: 'utility',
    language: 'en',
    params: ['business'],
  },
} as const;
export type WhatsappTemplateKey = keyof typeof WHATSAPP_TEMPLATES;

/** The text a missing line renders as (Meta rejects an empty variable). */
export const DAILY_SUMMARY_EMPTY_LINE = '—';
