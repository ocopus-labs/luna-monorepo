import {
  CAMPAIGN_DAILY_CAP_DEFAULT,
  CAMPAIGN_DAILY_CAP_MAX,
  CAMPAIGN_FREQUENCY_CAP_DEFAULT,
  CAMPAIGN_FREQUENCY_CAP_LIMITS,
  CAMPAIGN_SEND_WINDOW_DEFAULT,
  CAMPAIGN_SEND_WINDOW_LIMITS,
  hhmmToMinutes,
} from '@ocopus/domain';
import {
  formatDateOnlyInTz,
  wallClockMinutesOf,
  wallClockMinutesToUtc,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';

/**
 * Campaign send safety (customers-brief D14, §10): the business-time send
 * window, the per-customer frequency cap and the per-business daily cap.
 * Pure: every function takes the instant and the timezone it reasons in.
 */

export interface CampaignSendSettings {
  sendWindow: { start: string; end: string };
  frequencyCap: { count: number; days: number };
  dailyCap: number;
  fromName: string | null;
  replyTo: string | null;
  postalAddress: string | null;
}

export const DEFAULT_CAMPAIGN_SETTINGS: CampaignSendSettings = {
  sendWindow: { ...CAMPAIGN_SEND_WINDOW_DEFAULT },
  frequencyCap: { ...CAMPAIGN_FREQUENCY_CAP_DEFAULT },
  dailyCap: CAMPAIGN_DAILY_CAP_DEFAULT,
  fromName: null,
  replyTo: null,
  postalAddress: null,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidReplyTo(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

/**
 * Why a settings object is refused, or null. The window must sit inside
 * 08:00-22:00 with start before end (at least an hour); the frequency cap can
 * only tighten (≤ 2 per ≥ 7 days); the daily cap is 1-2,000.
 */
export function campaignSettingsError(s: CampaignSendSettings): string | null {
  const start = hhmmToMinutes(s.sendWindow.start);
  const end = hhmmToMinutes(s.sendWindow.end);
  const earliest = hhmmToMinutes(CAMPAIGN_SEND_WINDOW_LIMITS.earliest)!;
  const latest = hhmmToMinutes(CAMPAIGN_SEND_WINDOW_LIMITS.latest)!;
  if (start === null || end === null) return 'sendWindow';
  if (start < earliest || end > latest || end - start < 60) return 'sendWindow';
  const f = CAMPAIGN_FREQUENCY_CAP_LIMITS;
  const { count, days } = s.frequencyCap;
  if (!Number.isInteger(count) || count < f.minCount || count > f.maxCount) {
    return 'frequencyCap.count';
  }
  if (!Number.isInteger(days) || days < f.minDays || days > f.maxDays) {
    return 'frequencyCap.days';
  }
  if (
    !Number.isInteger(s.dailyCap) ||
    s.dailyCap < 1 ||
    s.dailyCap > CAMPAIGN_DAILY_CAP_MAX
  ) {
    return 'dailyCap';
  }
  if (s.replyTo && !isValidReplyTo(s.replyTo)) return 'replyTo';
  if (s.fromName && s.fromName.length > 80) return 'fromName';
  if (s.postalAddress && s.postalAddress.length > 300) return 'postalAddress';
  return null;
}

/**
 * The stored `Restaurant.settings.campaigns`, with defaults filled and any
 * out-of-bounds stored value replaced by its default (a hand-edited row can
 * never widen the window or lift a cap).
 */
export function readCampaignSettings(settings: unknown): CampaignSendSettings {
  const raw =
    settings && typeof settings === 'object'
      ? ((settings as Record<string, unknown>).campaigns as
          Record<string, unknown> | undefined)
      : undefined;
  const d = DEFAULT_CAMPAIGN_SETTINGS;
  if (!raw || typeof raw !== 'object') {
    return {
      ...d,
      sendWindow: { ...d.sendWindow },
      frequencyCap: { ...d.frequencyCap },
    };
  }
  const win = (raw.sendWindow ?? {}) as Record<string, unknown>;
  const freq = (raw.frequencyCap ?? {}) as Record<string, unknown>;
  const str = (v: unknown) =>
    typeof v === 'string' && v.trim() ? v.trim() : null;
  const out: CampaignSendSettings = {
    sendWindow: {
      start: typeof win.start === 'string' ? win.start : d.sendWindow.start,
      end: typeof win.end === 'string' ? win.end : d.sendWindow.end,
    },
    frequencyCap: {
      count: typeof freq.count === 'number' ? freq.count : d.frequencyCap.count,
      days: typeof freq.days === 'number' ? freq.days : d.frequencyCap.days,
    },
    dailyCap: typeof raw.dailyCap === 'number' ? raw.dailyCap : d.dailyCap,
    fromName: str(raw.fromName),
    replyTo: str(raw.replyTo),
    postalAddress: str(raw.postalAddress),
  };
  // Each part is checked on its own (the error helper stops at the first),
  // so one bad stored value can't hide another.
  for (let i = 0; i < 6; i++) {
    const bad = campaignSettingsError(out);
    if (!bad) break;
    if (bad.startsWith('sendWindow')) out.sendWindow = { ...d.sendWindow };
    else if (bad.startsWith('frequencyCap'))
      out.frequencyCap = { ...d.frequencyCap };
    else if (bad === 'dailyCap') out.dailyCap = d.dailyCap;
    else if (bad === 'replyTo') out.replyTo = null;
    else if (bad === 'fromName') out.fromName = null;
    else if (bad === 'postalAddress') out.postalAddress = null;
  }
  return out;
}

function windowMinutes(window: { start: string; end: string }) {
  return {
    start:
      hhmmToMinutes(window.start) ??
      hhmmToMinutes(CAMPAIGN_SEND_WINDOW_DEFAULT.start)!,
    end:
      hhmmToMinutes(window.end) ??
      hhmmToMinutes(CAMPAIGN_SEND_WINDOW_DEFAULT.end)!,
  };
}

/** Whether `instant` falls in [start, end) on the business's wall clock. */
export function isInsideSendWindow(
  instant: Date,
  timeZone: string,
  window: { start: string; end: string },
): boolean {
  const { start, end } = windowMinutes(window);
  const m = wallClockMinutesOf(instant, timeZone);
  return m >= start && m < end;
}

/**
 * The next instant the window opens, at or after `instant`: `instant` itself
 * when it is inside the window, today's start when before it, and tomorrow's
 * start when after it.
 */
export function nextSendWindowStart(
  instant: Date,
  timeZone: string,
  window: { start: string; end: string },
): Date {
  const { start, end } = windowMinutes(window);
  const m = wallClockMinutesOf(instant, timeZone);
  if (m >= start && m < end) return instant;
  const today = formatDateOnlyInTz(instant, timeZone);
  return wallClockMinutesToUtc(
    today,
    m < start ? start : start + 1440,
    timeZone,
  );
}

/** The business-time calendar day key (`YYYY-MM-DD`) a send is counted on. */
export function sendDayKey(instant: Date, timeZone: string): string {
  return formatDateOnlyInTz(instant, timeZone);
}

/**
 * A schedule input is a business-time wall clock `YYYY-MM-DDTHH:mm`. Returns
 * the UTC instant, or null when malformed or a time that doesn't exist (DST
 * gap: the round trip disagrees).
 */
export function parseBusinessWallClock(
  value: string,
  timeZone: string,
): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const at = zonedWallClockToUtc(y, mo, d, timeZone, h, mi);
  const back = `${formatDateOnlyInTz(at, timeZone)}T${String(Math.floor(wallClockMinutesOf(at, timeZone) / 60)).padStart(2, '0')}:${String(wallClockMinutesOf(at, timeZone) % 60).padStart(2, '0')}`;
  return back === value.trim() ? at : null;
}

/** The furthest a campaign may be scheduled ahead. */
export const CAMPAIGN_MAX_SCHEDULE_DAYS = 90;

export type ScheduleRefusal =
  'CAMPAIGN_SCHEDULE_INVALID' | 'CAMPAIGN_OUTSIDE_SEND_WINDOW';

/** Why a schedule (or a send-now at `now`) is refused, or null. */
export function scheduleRefusal(
  at: Date | null,
  now: Date,
  timeZone: string,
  window: { start: string; end: string },
): ScheduleRefusal | null {
  if (at === null) return 'CAMPAIGN_SCHEDULE_INVALID';
  if (at.getTime() < now.getTime() - 60_000) return 'CAMPAIGN_SCHEDULE_INVALID';
  if (at.getTime() > now.getTime() + CAMPAIGN_MAX_SCHEDULE_DAYS * 86_400_000) {
    return 'CAMPAIGN_SCHEDULE_INVALID';
  }
  if (!isInsideSendWindow(at, timeZone, window))
    return 'CAMPAIGN_OUTSIDE_SEND_WINDOW';
  return null;
}

/** The start of the frequency-cap window ending at `now`. */
export function frequencyWindowStart(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

export type RecipientExclusion =
  'inactive' | 'no_email' | 'unsubscribed' | 'no_consent' | 'frequency_cap';

/**
 * Whether one recipient may be emailed right now (checked per recipient at
 * send time, CRM-FR-31): a live active customer, with an email, whose email
 * marketing consent is `granted`, contacted fewer than `cap` times in the
 * frequency window. Null means send. The order is the audience breakdown's.
 */
export function recipientExclusion(input: {
  customer: {
    status: string;
    erasedAt: Date | null;
    mergedIntoId: string | null;
    hasEmail: boolean;
  } | null;
  consentState: string | null;
  recentSends: number;
  frequencyCap: number;
}): RecipientExclusion | null {
  const c = input.customer;
  if (!c || c.status !== 'active' || c.erasedAt || c.mergedIntoId)
    return 'inactive';
  if (!c.hasEmail) return 'no_email';
  if (input.consentState === 'unsubscribed') return 'unsubscribed';
  if (input.consentState !== 'granted') return 'no_consent';
  if (input.recentSends >= input.frequencyCap) return 'frequency_cap';
  return null;
}

/**
 * D17 / BE-CUS-26: turning `campaigns` off pauses every scheduled or sending
 * campaign (kept, not deleted). It resumes only when someone turns the
 * feature back on and presses Resume. Runs in the caller's transaction.
 */
export async function pauseCampaignsForFeatureOff(
  tx: { campaign: { updateMany: (args: any) => Promise<{ count: number }> } },
  restaurantId: string,
): Promise<number> {
  const r = await tx.campaign.updateMany({
    where: { restaurantId, status: { in: ['scheduled', 'sending', 'paused'] } },
    data: {
      status: 'paused',
      pausedReason: 'FEATURE_DISABLED',
      resumeAt: null,
    },
  });
  return r.count;
}
