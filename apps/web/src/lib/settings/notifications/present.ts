import { ApiError } from '@ocopus/client-core';
import { DAILY_SUMMARY_SECTION_INFO, type DailySummarySection } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import type { BadgeTone } from '@ocopus/ui';
import { roleName } from '$lib/i18n/labels';

/**
 * Words and tones for Settings › Notifications › Daily summary
 * (restroiq-gaps-brief §1.8). Pure: every value is the server's; this only
 * says it in words.
 */

type Recipient = {
  status: 'invited' | 'pending' | 'active' | 'stopped';
  channel: 'whatsapp' | 'email';
  roleAllowed: boolean;
  role: string | null;
  lastDelivery: { status: string; reason: string | null } | null;
};

const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Platform admin',
  franchise_owner: 'Franchise owner',
  restaurant_owner: 'Owner',
  manager: 'Manager',
  accountant: 'Accountant',
  staff: 'Staff',
};

/** English keeps this page's own role words; other languages use the shell's (or this page's). */
export function roleLabel(role: string | null | undefined): string {
  if (!role) return m.settings_notif_role_none();
  const english = ROLE_LABELS[role] ?? role;
  if (getLocale() === 'en') return english;
  if (role === 'super_admin') return m.settings_notif_role_admin();
  if (role === 'restaurant_owner') return m.settings_notif_role_owner();
  return roleName(role, english);
}

const SECTIONS: Record<DailySummarySection, { label: () => string; description: () => string }> = {
  sales: {
    label: m.settings_notif_section_sales,
    description: m.settings_notif_section_sales_desc,
  },
  orders: { label: m.settings_feature_orders, description: m.settings_notif_section_orders_desc },
  top_items: {
    label: m.settings_notif_section_top_items,
    description: m.settings_notif_section_top_items_desc,
  },
  payments: {
    label: m.settings_notif_section_payments,
    description: m.settings_notif_section_payments_desc,
  },
  cash: { label: m.settings_notif_section_cash, description: m.settings_notif_section_cash_desc },
  low_stock: {
    label: m.settings_notif_section_low_stock,
    description: m.settings_notif_section_low_stock_desc,
  },
};

/** A summary line's name; English is the domain's. */
export function sectionLabel(section: DailySummarySection): string {
  const english = DAILY_SUMMARY_SECTION_INFO[section].label;
  return getLocale() === 'en' ? english : (SECTIONS[section]?.label() ?? english);
}

export function sectionDescription(section: DailySummarySection): string {
  const english = DAILY_SUMMARY_SECTION_INFO[section].description;
  return getLocale() === 'en' ? english : (SECTIONS[section]?.description() ?? english);
}

export interface RecipientStatus {
  label: string;
  tone: Exclude<BadgeTone, 'outline'>;
}

/** The badge in words (§1.8): Waiting for code · Active · Stopped · Failed last time. */
export function recipientStatus(r: Recipient): RecipientStatus {
  if (r.status === 'stopped') return { label: m.settings_notif_status_stopped(), tone: 'neutral' };
  if (r.status === 'invited') return { label: m.settings_notif_status_invited(), tone: 'info' };
  if (r.status === 'pending') return { label: m.settings_notif_status_pending(), tone: 'warning' };
  if (!r.roleAllowed) return { label: m.settings_notif_status_skipped(), tone: 'warning' };
  const last = r.lastDelivery;
  if (last?.status === 'failed') {
    return { label: m.settings_notif_status_failed(), tone: 'destructive' };
  }
  if (r.channel === 'whatsapp' && last?.status === 'sent' && last.reason?.startsWith('whatsapp:')) {
    return { label: m.settings_notif_status_email_fallback(), tone: 'info' };
  }
  return { label: m.settings_notif_status_active(), tone: 'success' };
}

/** A line under the row explaining a non-obvious state, or null. */
export function recipientNote(r: Recipient, whatsappOnPlan: boolean): string | null {
  if (r.status === 'stopped') return m.settings_notif_note_stopped();
  if (r.status === 'invited') return m.settings_notif_note_invited();
  if (r.status === 'active' && !r.roleAllowed) {
    return r.role
      ? m.settings_notif_note_role({ role: roleLabel(r.role).toLowerCase() })
      : m.settings_notif_note_not_member();
  }
  if (r.status === 'active' && r.channel === 'whatsapp' && !whatsappOnPlan) {
    return m.settings_notif_note_no_whatsapp();
  }
  if (r.lastDelivery?.status === 'failed') {
    return r.lastDelivery.reason === 'no_email'
      ? m.settings_notif_note_no_email()
      : m.settings_notif_note_both_failed();
  }
  return null;
}

/** `+91` unless the input already carries a country code. */
export function withDefaultCountryCode(input: string): string {
  const t = input.trim();
  if (!t) return t;
  if (t.startsWith('+')) return t;
  const digits = t.replace(/\D/g, '');
  if (digits.length === 10) return `+91 ${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91 ${digits.slice(1)}`;
  return `+${digits}`;
}

/** Loose client check (the server's libphonenumber check decides). */
export function looksLikePhone(input: string): boolean {
  const digits = input.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

/** `09:00` → `9:00 am`. */
export function clockLabel(hhmm: string): string {
  const [h = NaN, m = NaN] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** The send time must sit on a 15-minute step. */
export function isQuarterHour(hhmm: string): boolean {
  return /^([01]\d|2[0-3]):(00|15|30|45)$/.test(hhmm);
}

/** WhatsApp's `*bold*` → segments, so the preview shows what the phone shows. */
export function whatsappSegments(line: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  const re = /\*([^*\n]+)\*/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), bold: false });
    out.push({ text: m[1]!, bold: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last), bold: false });
  return out;
}

/** The code `ApiError` carries, if any. */
export function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? (error.code ?? null) : null;
}
