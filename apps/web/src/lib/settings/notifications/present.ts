import { ApiError } from '@ocopus/client-core';
import type { BadgeTone } from '@ocopus/ui';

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

export function roleLabel(role: string | null | undefined): string {
  if (!role) return 'No longer a member';
  return ROLE_LABELS[role] ?? role;
}

export interface RecipientStatus {
  label: string;
  tone: Exclude<BadgeTone, 'outline'>;
}

/** The badge in words (§1.8): Waiting for code · Active · Stopped · Failed last time. */
export function recipientStatus(r: Recipient): RecipientStatus {
  if (r.status === 'stopped') return { label: 'Stopped', tone: 'neutral' };
  if (r.status === 'invited') return { label: 'Invited', tone: 'info' };
  if (r.status === 'pending') return { label: 'Waiting for code', tone: 'warning' };
  if (!r.roleAllowed) return { label: 'Skipped: role', tone: 'warning' };
  const last = r.lastDelivery;
  if (last?.status === 'failed') return { label: 'Failed last time', tone: 'destructive' };
  if (r.channel === 'whatsapp' && last?.status === 'sent' && last.reason?.startsWith('whatsapp:')) {
    return { label: 'Sent by email last time', tone: 'info' };
  }
  return { label: 'Active', tone: 'success' };
}

/** A line under the row explaining a non-obvious state, or null. */
export function recipientNote(r: Recipient, whatsappOnPlan: boolean): string | null {
  if (r.status === 'stopped') return 'They stopped the summaries. Add the number again to restart.';
  if (r.status === 'invited') {
    return 'They add and confirm their own number in Account › Notifications.';
  }
  if (r.status === 'active' && !r.roleAllowed) {
    return r.role
      ? `Now ${roleLabel(r.role).toLowerCase()}, so nothing is sent: sales figures go to owners, managers and the accountant only.`
      : "They're no longer a member, so nothing is sent.";
  }
  if (r.status === 'active' && r.channel === 'whatsapp' && !whatsappOnPlan) {
    return "WhatsApp isn't on this plan, so their summary goes to their account email.";
  }
  if (r.lastDelivery?.status === 'failed') {
    return r.lastDelivery.reason === 'no_email'
      ? 'Their account has no email to fall back to.'
      : "WhatsApp and the email copy both failed. It's tried again tomorrow.";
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
