import {
  formatDateOnlyInTz,
  isValidTimeZone,
  startOfDayOffsetInTz,
  startOfMonthOffsetInTz,
} from 'src/lib/common/utils/date.util';

/**
 * The assistant allowance period (BE-AI-05, brief §7.3): pure, so the
 * rollover rules are unit-tested without a database.
 */

/** The launch market's zone, used when a business has none of its own. */
export const ALLOWANCE_FALLBACK_TZ = 'Asia/Kolkata';

/**
 * The zone an allowance (and the per-person daily limit) resets in: the
 * business's own, falling back to IST.
 *
 * `UTC` counts as unset: it is the `restaurants.timezone` column default, so
 * a business that never chose a zone carries it, and for the India launch
 * market a UTC month would roll over at 5:30 in the morning.
 */
export function allowanceTimezone(timezone: string | null | undefined): string {
  if (!timezone || timezone === 'UTC') return ALLOWANCE_FALLBACK_TZ;
  return isValidTimeZone(timezone) ? timezone : ALLOWANCE_FALLBACK_TZ;
}

export interface AllowancePeriod {
  /** `YYYY-MM` or `trial:<subscriptionId>`. */
  key: string;
  start: Date;
  /** Exclusive: the instant the allowance resets. */
  end: Date;
  /** Messages the plan grants this period; -1 unlimited. */
  planLimit: number;
}

/** What the period needs from the entitlement (`resolveEntitlement`). */
export interface PeriodEntitlement {
  entitled: 'paid' | 'comp' | 'trial' | 'grace' | 'free';
  subscriptionId: string | null;
  trialEndsAt: Date | null;
  limits: { aiMessages: number };
}

/**
 * The period `now` falls in.
 *
 * A trial is one period for the whole trial (Pro trial: 150 messages for the
 * 14 days), keyed on the subscription so a later trial never inherits it.
 * Everything else is the business-local calendar month: it resets on the 1st
 * at local midnight, independent of the billing anchor, so the meter reads
 * "resets 1 Nov" for every business.
 */
export function periodFor(
  entitlement: PeriodEntitlement,
  timezone: string,
  now: Date,
): AllowancePeriod {
  const planLimit = entitlement.limits.aiMessages;
  // A trial keeps its own key even without a usable end date (the trial
  // allowance must never be charged to, or carry into, a paid month's key);
  // the period then ends with the month.
  if (entitlement.entitled === 'trial' && entitlement.subscriptionId) {
    const end =
      entitlement.trialEndsAt &&
      entitlement.trialEndsAt.getTime() > now.getTime()
        ? entitlement.trialEndsAt
        : monthStart(now, timezone, 1);
    return {
      key: `trial:${entitlement.subscriptionId}`,
      start: startOfDayOffsetInTz(now, 0, timezone),
      end,
      planLimit,
    };
  }
  const start = monthStart(now, timezone, 0);
  return {
    key: formatDateOnlyInTz(start, timezone).slice(0, 7),
    start,
    end: monthStart(now, timezone, 1),
    planLimit,
  };
}

/** Local midnight on the 1st of the month `delta` months from `now`'s. */
function monthStart(now: Date, timezone: string, delta: number): Date {
  // `startOfMonthOffsetInTz` keeps the day of month, so step back to the 1st
  // first: the day count of the current month is known from the local date.
  const day = Number(formatDateOnlyInTz(now, timezone).slice(8, 10));
  const firstOfThis = startOfDayOffsetInTz(now, -(day - 1), timezone);
  return delta === 0
    ? firstOfThis
    : startOfMonthOffsetInTz(firstOfThis, delta, timezone);
}

/**
 * The tighter of the owner's per-person daily limit and the platform's env
 * ceiling (`AGENT_DAILY_MESSAGE_LIMIT`, BE-AI-06); null when neither applies.
 */
export function personLimitOf(
  ownerLimit: number | null,
  platformCeiling: number | null,
): number | null {
  if (ownerLimit === null) return platformCeiling;
  if (platformCeiling === null) return ownerLimit;
  return Math.min(ownerLimit, platformCeiling);
}

/** Next local midnight: when the per-person daily limit resets. */
export function nextLocalMidnight(now: Date, timezone: string): Date {
  return startOfDayOffsetInTz(now, 1, timezone);
}
