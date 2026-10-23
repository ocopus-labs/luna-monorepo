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
import { m } from '@ocopus/i18n/messages';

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

const STATUS: Record<CampaignStatus, { label: () => string; tone: BadgeTone }> = {
  draft: { label: m.campaigns_status_draft, tone: 'neutral' },
  scheduled: { label: m.campaigns_status_scheduled, tone: 'info' },
  sending: { label: m.campaigns_status_sending, tone: 'primary' },
  sent: { label: m.campaigns_status_sent, tone: 'success' },
  partially_failed: { label: m.campaigns_status_partially_failed, tone: 'warning' },
  failed: { label: m.campaigns_status_failed, tone: 'destructive' },
  paused: { label: m.campaigns_status_paused, tone: 'warning' },
  cancelled: { label: m.campaigns_status_cancelled, tone: 'outline' },
};

export function campaignStatus(status: string): { label: string; tone: BadgeTone } {
  const s = STATUS[status as CampaignStatus];
  return s ? { label: s.label(), tone: s.tone } : { label: status, tone: 'neutral' };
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
        ? m.campaigns_detail_resumes({ time: formatDateTime(c.resumeAt, { timeZone: timezone }) })
        : m.campaigns_detail_until_resumed();
    default:
      return null;
  }
}

/** Why a campaign is paused, in a sentence. */
export function pauseReason(c: CampaignView, timezone: string): string {
  const at = c.resumeAt ? formatDateTime(c.resumeAt, { timeZone: timezone }) : null;
  switch (c.pausedReason) {
    case 'FEATURE_DISABLED':
      return m.campaigns_pause_feature_disabled();
    case 'CAMPAIGN_DAILY_CAP_REACHED':
      return at ? m.campaigns_pause_daily_cap_at({ time: at }) : m.campaigns_pause_daily_cap();
    case 'CAMPAIGN_OUTSIDE_SEND_WINDOW':
      return at ? m.campaigns_pause_window_at({ time: at }) : m.campaigns_pause_window();
    case 'MAIL_QUOTA_PAUSED':
      return at ? m.campaigns_pause_quota_at({ time: at }) : m.campaigns_pause_quota();
    case 'CAMPAIGN_ALLOWANCE_EXHAUSTED':
      return at ? m.campaigns_pause_allowance_at({ time: at }) : m.campaigns_pause_allowance();
    default:
      return m.campaigns_pause_other();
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
    { id: 'noConsent', label: m.campaigns_excl_no_consent(), value: e.noConsent },
    { id: 'unsubscribed', label: m.campaigns_excl_unsubscribed(), value: e.unsubscribed },
    { id: 'noEmail', label: m.campaigns_excl_no_email(), value: e.noEmail },
    {
      id: 'frequencyCap',
      label: frequency
        ? m.campaigns_excl_contacted({ count: frequency.count, days: frequency.days })
        : m.campaigns_excl_contacted_recently(),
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
    parts.push(
      m.campaigns_rule_min_orders({
        count: rules.minOrders,
        shown: formatCount(rules.minOrders),
      }),
    );
  if (rules.minSpend)
    parts.push(m.campaigns_rule_min_spend({ amount: formatMoney(rules.minSpend, currency) }));
  if (rules.lastVisitDays) {
    parts.push(
      rules.lastVisitDays === 1
        ? m.campaigns_rule_visited_today()
        : m.campaigns_rule_visited_days({ days: rules.lastVisitDays }),
    );
  }
  if (rules.tags?.length)
    parts.push(m.campaigns_rule_tags({ count: rules.tags.length, tags: rules.tags.join(', ') }));
  if (rules.status === 'inactive') parts.push(m.campaigns_rule_inactive());
  if (rules.tierId) {
    const tier = tierName?.(rules.tierId) ?? null;
    parts.push(tier !== null ? m.campaigns_rule_tier({ name: tier }) : m.campaigns_rule_tier_set());
  }
  return parts.length ? parts.join(' · ') : m.campaigns_all_active();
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
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
