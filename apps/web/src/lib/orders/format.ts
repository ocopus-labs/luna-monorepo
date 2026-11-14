import {
  dateKey,
  formatDateTime,
  formatTime,
  callNumber,
  type ManualTender,
  type OrderView,
} from '@ocopus/client-core';
import {
  AGGREGATOR_CHANNEL_INFO,
  aggregatorOrderLabel,
  ITEM_STATUS_META,
  ORDER_PAYMENT_STATUS_META,
  ORDER_STATUS_META,
  statusTone,
  type PayAtDoorMethod,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { uiDateLocale } from '@ocopus/client-core';
import {
  itemStatusLabel,
  orderPaymentStatusLabel,
  orderSourceLabel,
  orderStatusLabel,
  orderTypeLabel,
} from '$lib/i18n/labels';

/** The number staff call out: the day's "27" (BE-ORD-11), or "C2D4" for older orders. */
export const shortNumber = (
  o: Pick<OrderView, 'orderNumber' | 'id'> & { dailyNumber?: number | null },
): string => callNumber({ orderNumber: o.orderNumber || o.id, dailyNumber: o.dailyNumber });

/** "T4 · Dine-in", "Takeaway", "Delivery". */
export function placeLabel(o: Pick<OrderView, 'orderType' | 'tableNumber'>): string {
  const type = o.orderType ? orderTypeLabel(o.orderType) : m.orders_place_order();
  return o.orderType === 'dine_in' && o.tableNumber
    ? m.orders_place_table_type({ table: o.tableNumber, type })
    : type;
}

/**
 * BE-OO-28 hints worth a manager's look on the approval card, in plain words.
 * `firstOrderOnTable` and `newDevice` are true for most QR orders, so they
 * stay off the card; unknown flags are skipped.
 */
const RISK_FLAG_LABELS: Readonly<Record<string, () => string>> = {
  tableNotSeated: m.orders_risk_table_not_seated,
  repeatRejectedDevice: m.orders_risk_repeat_rejected,
  farFromStore: m.orders_risk_far_from_store,
};

export function riskFlagLabels(o: Pick<OrderView, 'riskFlags'>): string[] {
  return o.riskFlags.flatMap((f) => {
    const words = RISK_FLAG_LABELS[f];
    return words ? [words()] : [];
  });
}

/**
 * "QR" / "Online" for customer orders; null for the POS. An app order has its
 * own chip (`AppOrderChip`, "Swiggy #4521") instead, so it is null here too.
 */
export function sourceLabel(o: Pick<OrderView, 'orderSource'>): string | null {
  return o.orderSource && o.orderSource !== 'pos' && o.orderSource !== 'aggregator'
    ? orderSourceLabel(o.orderSource)
    : null;
}

/** AG-05: "Swiggy #4521" for an app order; null otherwise. */
export function appOrderLabel(o: Pick<OrderView, 'channel' | 'externalOrderId'>): string | null {
  return o.channel ? aggregatorOrderLabel(o.channel, o.externalOrderId) : null;
}

/** The app's chart accent as a 1–8 index (the KDS ticket chip); null otherwise. */
export function appSourceTone(o: Pick<OrderView, 'channel'>): number | null {
  return o.channel ? Number(AGGREGATOR_CHANNEL_INFO[o.channel].accent.slice(6)) : null;
}

export const orderStatus = (s: string) => ({
  label: orderStatusLabel(s),
  tone: statusTone(ORDER_STATUS_META, s),
});
export const paymentStatus = (s: string) => ({
  label: orderPaymentStatusLabel(s),
  tone: statusTone(ORDER_PAYMENT_STATUS_META, s),
});
const EXPECTED_TENDER_LABELS: Readonly<Record<PayAtDoorMethod, () => string>> = {
  cash: m.orders_expected_cash,
  upi: m.orders_expected_upi,
  card: m.orders_expected_card,
};

/** CQ-15: "UPI expected": how the online guest said they'd pay in person; null when none. */
export function expectedTenderLabel(expected: PayAtDoorMethod | null): string | null {
  return expected ? EXPECTED_TENDER_LABELS[expected]() : null;
}

/**
 * The tender "Take payment" opens on: the one the guest said they'd use when
 * the till offers it (UPI opens on the QR for the exact amount), else the
 * first tender.
 */
export function payOpensOn(
  tenders: readonly ManualTender[],
  expected: PayAtDoorMethod | null,
): ManualTender {
  if (expected && (tenders as readonly string[]).includes(expected)) return expected;
  return tenders[0] ?? 'cash';
}

export const itemStatus = (s: string) => ({
  label: itemStatusLabel(s),
  tone: statusTone(ITEM_STATUS_META, s),
});

/** "18 min", "1 h 04 min". */
export function ageText(fromIso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 60_000));
  if (min < 60) return m.orders_age_minutes({ min });
  return m.orders_age_hours({ h: Math.floor(min / 60), min: String(min % 60).padStart(2, '0') });
}

/** KDS clock: "4:07" under an hour, then "1 h 04". */
export function elapsedClock(fromIso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return m.orders_clock_hours({
    h: Math.floor(s / 3600),
    min: String(Math.floor((s % 3600) / 60)).padStart(2, '0'),
  });
}

export function timeLabel(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  return formatTime(iso, { timeZone }).toLowerCase();
}

export function dateTimeLabel(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  return formatDateTime(iso, { timeZone });
}

/** "Today 12:24", "6 Oct, 21:05", or with the year when it isn't this year. */
export function shortDateTime(
  iso: string | null | undefined,
  timeZone: string,
  now = Date.now(),
): string {
  if (!iso) return '—';
  const day = dateKey(iso, { timeZone });
  const today = dateKey(now, { timeZone });
  const time = formatTime(iso, { timeZone });
  if (day === today) return m.orders_today_at({ time });
  const d = new Date(iso);
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = new Intl.DateTimeFormat(uiDateLocale(), {
    timeZone,
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(d);
  return `${date}, ${time}`;
}

/**
 * First item names for a compact row ("Masala dosa ×2, Chai ×2"). `nameOf`
 * picks the shown name (the captain passes the menu's translated one).
 */
export function itemsSummary(
  o: Pick<OrderView, 'lines'>,
  max = 2,
  nameOf: (line: OrderView['lines'][number]) => string = (l) => l.name,
): string {
  const live = o.lines.filter((l) => l.status !== 'cancelled');
  const head = live
    .slice(0, max)
    .map((l) => (l.quantity > 1 ? `${nameOf(l)} ×${l.quantity}` : nameOf(l)));
  const more = live.length - head.length;
  return more > 0 ? `${head.join(', ')} +${more}` : head.join(', ') || m.orders_no_items();
}

/**
 * Live item count (cancelled lines excluded). A cancelled order counts the
 * lines it had (QA P3-5: "0 items" beside its full total read as a bug).
 */
export const itemCount = (o: Pick<OrderView, 'lines'> & { status?: string }): number =>
  o.lines
    .filter((l) => o.status === 'cancelled' || l.status !== 'cancelled')
    .reduce((n, l) => n + l.quantity, 0);
