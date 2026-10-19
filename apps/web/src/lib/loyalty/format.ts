import { dateKey, formatMoney, shortDay } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * Loyalty words (customers-brief §5.4). Every number shown here is the
 * server's or the form's own input; nothing is totalled.
 */

export type PromotionTone = 'success' | 'info' | 'neutral' | 'warning';

/** A promotion's server status as a word and a tone (colour never alone). */
export function promotionStatus(status: string): { label: string; tone: PromotionTone } {
  switch (status) {
    case 'active':
      return { label: m.loyalty_status_active(), tone: 'success' };
    case 'scheduled':
      return { label: m.loyalty_status_scheduled(), tone: 'info' };
    case 'ended':
      return { label: m.loyalty_status_ended(), tone: 'neutral' };
    default:
      return { label: m.loyalty_status_inactive(), tone: 'warning' };
  }
}

export function promotionTypeLabel(type: string): string {
  return type === 'multiplier'
    ? m.loyalty_type_multiplier()
    : type === 'bonus_points'
      ? m.loyalty_type_bonus()
      : type;
}

/** "×2.00" (a true multiplication sign, two decimals). */
export function multiplierLabel(x: number | null | undefined): string {
  return x == null || !Number.isFinite(x) ? '—' : `×${x.toFixed(2)}`;
}

/** "1 – 7 Nov", "28 Oct – 3 Nov", "1 Nov" (adds the year when it isn't this year). */
export function dayRange(from: string, to: string, today: string): string {
  const year = (k: string) => (k.slice(0, 4) !== today.slice(0, 4) ? ` ${k.slice(0, 4)}` : '');
  if (from === to) return `${shortDay(from)}${year(from)}`;
  if (from.slice(0, 7) === to.slice(0, 7))
    return `${Number(from.slice(8))} – ${shortDay(to)}${year(to)}`;
  const fromYear = from.slice(0, 4) !== to.slice(0, 4) ? ` ${from.slice(0, 4)}` : '';
  return `${shortDay(from)}${fromYear} – ${shortDay(to)}${year(to)}`;
}

/** A promotion's window in the business timezone. */
export function promotionWindow(
  p: { startDate: string; endDate: string },
  timeZone: string,
  today: string,
): string {
  return dayRange(dateKey(p.startDate, { timeZone }), dateKey(p.endDate, { timeZone }), today);
}

/** "between 1 and 7 Nov" / "between 28 Oct and 3 Nov" / "on 1 Nov". */
function between(from: string, to: string): string {
  if (from === to) return m.loyalty_when_on({ day: shortDay(from) });
  if (from.slice(0, 7) === to.slice(0, 7))
    return m.loyalty_when_between({ from: String(Number(from.slice(8))), to: shortDay(to) });
  return m.loyalty_when_between({ from: shortDay(from), to: shortDay(to) });
}

/**
 * The create dialog's live summary: "Orders over ₹500.00 between 1 and 7 Nov
 * earn ×2 points." Null until the draft says enough.
 */
export function promotionSummary(
  d: {
    type: 'multiplier' | 'bonus_points';
    multiplier: number | null;
    bonusPoints: number | null;
    minOrder: string | null;
    from: string;
    to: string;
  },
  currency: string,
): string | null {
  if (!d.from || !d.to || d.to < d.from) return null;
  const mult =
    d.type === 'multiplier' && d.multiplier && d.multiplier > 1
      ? String(Number(d.multiplier.toFixed(2)))
      : null;
  const points =
    d.type === 'bonus_points' && d.bonusPoints && d.bonusPoints > 0
      ? new Intl.NumberFormat('en-IN').format(d.bonusPoints)
      : null;
  if (!mult && !points) return null;
  const min = d.minOrder && Number(d.minOrder) > 0 ? formatMoney(d.minOrder, currency) : null;
  const when = between(d.from, d.to);
  if (mult)
    return min
      ? m.loyalty_sum_min_mult({ min, when, mult })
      : m.loyalty_sum_all_mult({ when, mult });
  return min
    ? m.loyalty_sum_min_bonus({ min, when, points: points! })
    : m.loyalty_sum_all_bonus({ when, points: points! });
}
