import {
  dateKey,
  formatCount,
  formatDateTime,
  formatMoney,
  formatTime,
  type CampaignView,
  type SegmentRules,
} from '@ocopus/client-core';
import type { BadgeTone } from '@ocopus/ui';

/**
 * Campaign words (customers-brief §5.6-5.7): status with the word beside the
 * colour, pause reasons, segment rules in words, and the audience exclusion
 * reasons. Every count is the server's; times are business-timezone.
 */

export type CampaignStatus =
  | 'draft'
  | 'scheduled'
  | 'sending'
  | 'sent'
  | 'partially_failed'
  | 'failed'
  | 'paused'
  | 'cancelled';

const STATUS: Record<CampaignStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  sending: { label: 'Sending', tone: 'primary' },
  sent: { label: 'Sent', tone: 'success' },
  partially_failed: { label: 'Partially failed', tone: 'warning' },
  failed: { label: 'Failed', tone: 'destructive' },
  paused: { label: 'Paused', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'outline' },
};

export function campaignStatus(status: string): { label: string; tone: BadgeTone } {
  return STATUS[status as CampaignStatus] ?? { label: status, tone: 'neutral' };
}

/** Statuses that will not change again. */
export const TERMINAL: readonly string[] = ['sent', 'partially_failed', 'failed', 'cancelled'];

/** "Scheduled · 12 Nov, 18:00", "Sending · 140 / 412", "Paused · resumes 10:00". */
export function statusDetail(c: CampaignView, timezone: string): string | null {
  const f = c.figures;
  switch (c.status) {
    case 'scheduled':
      return c.scheduledAt ? formatDateTime(c.scheduledAt, { timeZone: timezone }) : null;
    case 'sending': {
      const done = f.sent + f.failed + f.excludedAtSend;
      return f.recipients ? `${formatCount(done)} / ${formatCount(f.recipients)}` : null;
    }
    case 'paused':
      return c.resumeAt
        ? `resumes ${formatDateTime(c.resumeAt, { timeZone: timezone })}`
        : 'until resumed';
    default:
      return null;
  }
}

/** Why a campaign is paused, in a sentence. */
export function pauseReason(c: CampaignView, timezone: string): string {
  const at = c.resumeAt ? formatDateTime(c.resumeAt, { timeZone: timezone }) : null;
  switch (c.pausedReason) {
    case 'FEATURE_DISABLED':
      return 'Campaigns were turned off for this business. Nothing more goes out until you resume it.';
    case 'CAMPAIGN_DAILY_CAP_REACHED':
      return `Today’s email limit is used up. It carries on ${at ?? 'tomorrow'} with the people still waiting.`;
    case 'CAMPAIGN_OUTSIDE_SEND_WINDOW':
      return `The send window closed. It carries on ${at ?? 'when it opens'}.`;
    case 'MAIL_QUOTA_PAUSED':
      return `Our email provider paused sending. Nobody was skipped; it carries on ${at ?? 'shortly'}.`;
    default:
      return 'Paused.';
  }
}

export interface ExclusionCounts {
  noEmail: number;
  unsubscribed: number;
  noConsent: number;
  frequencyCap: number;
}

export function exclusionRows(
  e: ExclusionCounts,
  frequency: { count: number; days: number } | null,
) {
  return [
    { id: 'noConsent', label: 'No email consent', value: e.noConsent },
    { id: 'unsubscribed', label: 'Unsubscribed', value: e.unsubscribed },
    { id: 'noEmail', label: 'No email address', value: e.noEmail },
    {
      id: 'frequencyCap',
      label: frequency
        ? `Contacted ${frequency.count === 1 ? 'once' : `${frequency.count} times`} in ${frequency.days} days`
        : 'Contacted recently',
      value: e.frequencyCap,
    },
  ];
}

/** "5+ orders · spent ₹2,000.00+ · visited in the last 30 days · tag VIP". */
export function rulesInWords(
  rules: Omit<SegmentRules, 'status'> & { status?: string },
  currency: string,
  tierName?: (id: string) => string | null,
): string {
  const parts: string[] = [];
  if (rules.minOrders)
    parts.push(`${formatCount(rules.minOrders)}+ order${rules.minOrders === 1 ? '' : 's'}`);
  if (rules.minSpend) parts.push(`spent ${formatMoney(rules.minSpend, currency)}+`);
  if (rules.lastVisitDays) {
    parts.push(
      rules.lastVisitDays === 1
        ? 'visited today'
        : `visited in the last ${rules.lastVisitDays} days`,
    );
  }
  if (rules.tags?.length)
    parts.push(`${rules.tags.length === 1 ? 'tag' : 'tags'} ${rules.tags.join(', ')}`);
  if (rules.status === 'inactive') parts.push('inactive');
  if (rules.tierId) parts.push(`tier ${tierName?.(rules.tierId) ?? 'set'}`);
  return parts.length ? parts.join(' · ') : 'All active customers';
}

/** "10:00–21:00". */
export function windowLabel(w: { start: string; end: string }): string {
  return `${w.start}–${w.end}`;
}

/** The local wall clock a schedule input holds, from an instant. */
export function wallClockOf(
  at: string | number | Date,
  timezone: string,
): { date: string; time: string } {
  return {
    date: dateKey(at, { timeZone: timezone }),
    time: formatTime(at, { timeZone: timezone }),
  };
}

/** `HH:mm` → minutes, or null. */
export function minutesOf(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
