import { dateKey, formatMoney, shortDay } from '@ocopus/client-core';

/**
 * Loyalty words (customers-brief §5.4). Every number shown here is the
 * server's or the form's own input; nothing is totalled.
 */

export type PromotionTone = 'success' | 'info' | 'neutral' | 'warning';

/** A promotion's server status as a word and a tone (colour never alone). */
export function promotionStatus(status: string): { label: string; tone: PromotionTone } {
  switch (status) {
    case 'active':
      return { label: 'Active', tone: 'success' };
    case 'scheduled':
      return { label: 'Scheduled', tone: 'info' };
    case 'ended':
      return { label: 'Ended', tone: 'neutral' };
    default:
      return { label: 'Inactive', tone: 'warning' };
  }
}

export function promotionTypeLabel(type: string): string {
  return type === 'multiplier' ? 'Multiplier' : type === 'bonus_points' ? 'Bonus points' : type;
}

/** "×2.00" (a true multiplication sign, two decimals). */
export function multiplierLabel(m: number | null | undefined): string {
  return m == null || !Number.isFinite(m) ? '—' : `×${m.toFixed(2)}`;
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
  if (from === to) return `on ${shortDay(from)}`;
  if (from.slice(0, 7) === to.slice(0, 7))
    return `between ${Number(from.slice(8))} and ${shortDay(to)}`;
  return `between ${shortDay(from)} and ${shortDay(to)}`;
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
  const reward =
    d.type === 'multiplier'
      ? d.multiplier && d.multiplier > 1
        ? `×${Number(d.multiplier.toFixed(2))} points`
        : null
      : d.bonusPoints && d.bonusPoints > 0
        ? `${new Intl.NumberFormat('en-IN').format(d.bonusPoints)} bonus points`
        : null;
  if (!reward) return null;
  const min = d.minOrder && Number(d.minOrder) > 0 ? formatMoney(d.minOrder, currency) : null;
  const who = min ? `Orders over ${min}` : 'Every order';
  const verb = min ? 'earn' : 'earns';
  return `${who} ${between(d.from, d.to)} ${verb} ${reward}${d.type === 'bonus_points' ? ' each' : ''}.`;
}
