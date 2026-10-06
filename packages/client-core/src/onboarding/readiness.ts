import { WALL_CLOCK_TIME_PATTERN, WEEKDAYS, type Weekday } from '@ocopus/domain';
import type { DayHours, PaymentCredential } from './model';

/**
 * "Recommended next" readiness (PRD 02 ONB-FR-31). Derived on render from
 * API data, never stored, and never blocks Launch. The payments evaluator is
 * the one PRD 16 SET-FR-67 reuses.
 */

export type Readiness =
  | { readonly status: 'ready'; readonly detail: string }
  | { readonly status: 'attention'; readonly detail: string }
  /** No backend data to judge by (e.g. service charge before BE-05). */
  | { readonly status: 'unknown'; readonly detail: string };

const GATEWAYS = ['razorpay', 'stripe'];

/**
 * Online payments are ready when a Razorpay or Stripe credential is enabled
 * with a webhook secret on the business, or the platform collects for it.
 */
export function paymentsReadiness(credentials: readonly PaymentCredential[]): Readiness {
  const gateways = credentials.filter((c) => GATEWAYS.includes(c.provider));
  const ready = gateways.find(
    (c) =>
      c.enabled &&
      ((c.source === 'business' && c.hasSecretKey && c.hasWebhookSecret) ||
        c.source === 'platform'),
  );
  if (ready) {
    const name = ready.provider === 'razorpay' ? 'Razorpay' : 'Stripe';
    return {
      status: 'ready',
      detail: ready.source === 'platform' ? `${name} through the platform` : `${name} is connected`,
    };
  }
  const missingWebhook = gateways.find(
    (c) => c.enabled && c.source === 'business' && !c.hasWebhookSecret,
  );
  if (missingWebhook) return { status: 'attention', detail: 'Webhook secret missing' };
  return { status: 'attention', detail: 'No payment gateway connected yet' };
}

function isOpenDay(day: DayHours | undefined): boolean {
  return (
    !!day &&
    day.isClosed !== true &&
    WALL_CLOCK_TIME_PATTERN.test(day.open) &&
    WALL_CLOCK_TIME_PATTERN.test(day.close) &&
    day.open !== day.close
  );
}

/** Hours are set when at least one weekday is open (`settings.businessHours`). */
export function hoursReadiness(hours: Readonly<Record<string, DayHours>> | null): Readiness {
  const open = WEEKDAYS.filter((d) => isOpenDay(hours?.[d] ?? hours?.[d.toLowerCase()]));
  if (open.length === 0) return { status: 'attention', detail: 'No opening hours yet' };
  return {
    status: 'ready',
    detail: open.length === 7 ? 'Open every day' : `Open ${open.length} days a week`,
  };
}

/**
 * Service charge is decided when `settings.serviceCharge` is saved; a saved
 * 0% counts. Before BE-05 the API doesn't return the field (`undefined`), so
 * the item is a link with no state.
 */
export function serviceChargeReadiness(serviceCharge?: number | null): Readiness {
  if (serviceCharge === undefined) {
    return { status: 'unknown', detail: 'Set it, or leave it at 0%, in Tax & charges' };
  }
  if (serviceCharge === null) return { status: 'attention', detail: 'Not decided yet' };
  return {
    status: 'ready',
    detail: serviceCharge === 0 ? 'No service charge' : `${serviceCharge}% on every bill`,
  };
}

// ── Hours editing helpers ───────────────────────────────────────────────

export type WeekHours = Record<Weekday, { open: string; close: string; closed: boolean }>;

/** Seed the editor from saved hours (any key case), or a sensible default. */
export function toWeekHours(saved: Readonly<Record<string, DayHours>> | null): WeekHours {
  const out = {} as WeekHours;
  for (const day of WEEKDAYS) {
    const s = saved?.[day] ?? saved?.[day.toLowerCase()];
    out[day] = s
      ? { open: s.open || '11:00', close: s.close || '23:00', closed: !isOpenDay(s) }
      : { open: '11:00', close: '23:00', closed: false };
  }
  return out;
}

/** The `settings.businessHours` body. `close < open` crosses midnight (API rule). */
export function fromWeekHours(week: WeekHours): Record<Weekday, DayHours> {
  const out = {} as Record<Weekday, DayHours>;
  for (const day of WEEKDAYS) {
    const d = week[day];
    out[day] = { open: d.open, close: d.close, isClosed: d.closed };
  }
  return out;
}

/** Per-day problem, or null. */
export function validateDayHours(day: {
  open: string;
  close: string;
  closed: boolean;
}): string | null {
  if (day.closed) return null;
  if (!WALL_CLOCK_TIME_PATTERN.test(day.open) || !WALL_CLOCK_TIME_PATTERN.test(day.close)) {
    return 'Enter both times as HH:MM.';
  }
  if (day.open === day.close) return 'Opening and closing times are the same.';
  return null;
}
