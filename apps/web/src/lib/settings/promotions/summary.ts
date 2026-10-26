import { formatMoney, uiDateLocale, type SchemeView } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-21: one line describing a scheme in Settings › Promotions ("Buy 2, get
 * 1 free · Clothing · 1 Nov – 7 Nov · Sat, Sun · 18:00–21:00"), and its
 * state on a given business date. Figures are the stored rule, never a
 * computed price.
 */

const money = (v: number | undefined, currency: string) => formatMoney(String(v ?? 0), currency);

/** What the scheme gives, in words. */
export function promotionOffer(p: SchemeView, currency: string): string {
  switch (p.kind) {
    case 'percent_off':
      return m.settings_promo_offer_percent({ value: String(p.value ?? 0) });
    case 'amount_off':
      return m.settings_promo_offer_amount({ amount: money(p.value, currency) });
    case 'buy_x_get_y':
      return (p.getPercent ?? 100) >= 100
        ? m.settings_promo_offer_bxgy_free({
            buy: String(p.buyQty ?? 0),
            get: String(p.getQty ?? 0),
          })
        : m.settings_promo_offer_bxgy_off({
            buy: String(p.buyQty ?? 0),
            get: String(p.getQty ?? 0),
            percent: String(p.getPercent ?? 0),
          });
    case 'n_for_price':
      return m.settings_promo_offer_bundle({
        count: String(p.bundleQty ?? 0),
        amount: money(p.bundlePrice, currency),
      });
    case 'bill_tier': {
      const tiers = [...(p.tiers ?? [])].sort((a, b) => a.minSubtotal - b.minSubtotal);
      return tiers
        .map((t) =>
          m.settings_promo_offer_tier({
            min: money(t.minSubtotal, currency),
            off:
              t.type === 'percentage'
                ? m.settings_promo_percent_value({ value: String(t.value) })
                : money(t.value, currency),
          }),
        )
        .join(', ');
    }
    default:
      return '';
  }
}

const WEEKDAYS = () => [
  m.settings_promo_day_sun(),
  m.settings_promo_day_mon(),
  m.settings_promo_day_tue(),
  m.settings_promo_day_wed(),
  m.settings_promo_day_thu(),
  m.settings_promo_day_fri(),
  m.settings_promo_day_sat(),
];

export const weekdayLabels = WEEKDAYS;

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat(uiDateLocale(), {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

/** When it runs, in words; empty when always. */
export function promotionWhen(p: SchemeView): string {
  const parts: string[] = [];
  if (p.startsOn && p.endsOn) parts.push(`${shortDate(p.startsOn)} – ${shortDate(p.endsOn)}`);
  else if (p.startsOn) parts.push(m.settings_promo_from_date({ date: shortDate(p.startsOn) }));
  else if (p.endsOn) parts.push(m.settings_promo_until_date({ date: shortDate(p.endsOn) }));
  if (p.days?.length && p.days.length < 7) {
    const names = WEEKDAYS();
    parts.push(p.days.map((d) => names[d]).join(', '));
  }
  if (p.fromTime || p.toTime) parts.push(`${p.fromTime ?? '00:00'}–${p.toTime ?? '24:00'}`);
  return parts.join(' · ');
}

export type PromotionState = 'running' | 'scheduled' | 'ended' | 'paused';

/** The scheme's state on `today` (`YYYY-MM-DD`, the business's date). */
export function promotionState(p: SchemeView, today: string): PromotionState {
  if (!p.active) return 'paused';
  if (p.endsOn && p.endsOn < today) return 'ended';
  if (p.startsOn && p.startsOn > today) return 'scheduled';
  return 'running';
}

/** Today's date in the business's zone. */
export function businessToday(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
