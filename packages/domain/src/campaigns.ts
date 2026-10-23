/**
 * Customers phase C (customers-brief §5.6-5.8, §6.7, D14): campaign and
 * recipient statuses, exclusion reasons, segment rule bounds and the send
 * safety defaults shared by the API and the web app.
 */

/** `campaigns.status` (CHECK in 20261020100000_campaigns_dispatch). */
export const CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'sending',
  'sent',
  'partially_failed',
  'failed',
  'paused',
  'cancelled',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** Statuses after which nothing more is sent. */
export const CAMPAIGN_TERMINAL_STATUSES = [
  'sent',
  'partially_failed',
  'failed',
  'cancelled',
] as const satisfies readonly CampaignStatus[];

/** Channels a campaign row may name. Only email is accepted at launch. */
export const CAMPAIGN_CHANNELS = ['email', 'sms', 'whatsapp'] as const;
export const CAMPAIGN_CHANNELS_ACCEPTED = ['email'] as const;

/**
 * `campaign_recipients.status`. `deferred` is retryable (the mail provider's
 * quota paused sending); `excluded` was eligible when the audience was built
 * but not at send time (consent changed, cap reached, email removed).
 */
export const CAMPAIGN_RECIPIENT_STATUSES = [
  'pending',
  'sending',
  'sent',
  'failed',
  'deferred',
  'excluded',
  'cancelled',
] as const;
export type CampaignRecipientStatus = (typeof CAMPAIGN_RECIPIENT_STATUSES)[number];

/**
 * Why a customer does not get a campaign, in the order the server checks
 * them (each customer is counted once, under the first reason that applies).
 */
export const CAMPAIGN_EXCLUSION_REASONS = [
  'no_email',
  'unsubscribed',
  'no_consent',
  'frequency_cap',
] as const;
export type CampaignExclusionReason = (typeof CAMPAIGN_EXCLUSION_REASONS)[number];

export const CAMPAIGN_EXCLUSION_LABELS: Record<CampaignExclusionReason, string> = {
  no_email: 'No email address',
  unsubscribed: 'Unsubscribed',
  no_consent: 'No email consent',
  frequency_cap: 'Contacted recently',
};

/** Why a campaign is paused (`campaigns.paused_reason`). */
export const CAMPAIGN_PAUSE_REASONS = [
  /** Campaigns was turned off for the business; resumes only by hand. */
  'FEATURE_DISABLED',
  /** Today's email cap is used up; resumes at the next window start. */
  'CAMPAIGN_DAILY_CAP_REACHED',
  /** The send ran past the window end; resumes at the next window start. */
  'CAMPAIGN_OUTSIDE_SEND_WINDOW',
  /** The mail provider reported its quota exhausted; resumes when it resets. */
  'MAIL_QUOTA_PAUSED',
  /**
   * Pricing v3 §3.14: the plan's campaign emails for this business-local
   * month are used up (Pro 2,000); resumes when the next month starts.
   */
  'CAMPAIGN_ALLOWANCE_EXHAUSTED',
] as const;
export type CampaignPauseReason = (typeof CAMPAIGN_PAUSE_REASONS)[number];

/** Send safety (D14). Tightening is allowed; removing is not. */
export const CAMPAIGN_SEND_WINDOW_DEFAULT = { start: '10:00', end: '21:00' } as const;
/** The widest window a business may set for email. */
export const CAMPAIGN_SEND_WINDOW_LIMITS = { earliest: '08:00', latest: '22:00' } as const;
export const CAMPAIGN_FREQUENCY_CAP_DEFAULT = { count: 2, days: 7 } as const;
/** At most `count` per `days`: count ≤ 2 and days ≥ 7 (it can only tighten). */
export const CAMPAIGN_FREQUENCY_CAP_LIMITS = {
  minCount: 1,
  maxCount: 2,
  minDays: 7,
  maxDays: 30,
} as const;
export const CAMPAIGN_DAILY_CAP_DEFAULT = 2000;
export const CAMPAIGN_DAILY_CAP_MAX = 2000;

/** Message bounds (§5.7). */
export const CAMPAIGN_SUBJECT_MAX = 150;
export const CAMPAIGN_BODY_MAX = 10_000;
export const CAMPAIGN_NAME_MAX = 120;

/** The fixed footer's wording version, stored on every campaign sent. */
export const CAMPAIGN_FOOTER_VERSION = 'footer-v1';

/** Segment rule bounds (CRM-FR-21, BE-CUS-40). Rules are AND-only. */
export const SEGMENT_RULE_LIMITS = {
  minOrdersMax: 100_000,
  minSpendMax: 100_000_000,
  lastVisitDaysMin: 1,
  lastVisitDaysMax: 3650,
  tagsMax: 20,
  tagMaxLength: 50,
} as const;
export const SEGMENT_RULE_FIELDS = [
  'minOrders',
  'minSpend',
  'lastVisitDays',
  'tags',
  'status',
  'tierId',
] as const;
export type SegmentRuleField = (typeof SEGMENT_RULE_FIELDS)[number];
/** Statuses a segment may select on (erased and merged are never members). */
export const SEGMENT_STATUSES = ['active', 'inactive'] as const;
/** Masked preview rows returned with a segment preview. */
export const SEGMENT_PREVIEW_ROWS = 20;

/** `HH:mm` → minutes since midnight, or null for anything else. */
export function hhmmToMinutes(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
