import {
  dateKey,
  formatDateTime,
  formatTime,
  callNumber,
  type OrderView,
} from '@ocopus/client-core';
import {
  AGGREGATOR_CHANNEL_INFO,
  aggregatorOrderLabel,
  ITEM_STATUS_META,
  ORDER_PAYMENT_STATUS_META,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_META,
  statusLabel,
  statusTone,
} from '@ocopus/domain/browser';
import { ORDER_TYPE_LABELS } from '$lib/pos/access';

/** The number staff call out: the day's "27" (BE-ORD-11), or "C2D4" for older orders. */
export const shortNumber = (
  o: Pick<OrderView, 'orderNumber' | 'id'> & { dailyNumber?: number | null },
): string => callNumber({ orderNumber: o.orderNumber || o.id, dailyNumber: o.dailyNumber });

/** "T4 · Dine-in", "Takeaway", "Delivery". */
export function placeLabel(o: Pick<OrderView, 'orderType' | 'tableNumber'>): string {
  const type = ORDER_TYPE_LABELS[o.orderType as keyof typeof ORDER_TYPE_LABELS] ?? 'Order';
  return o.orderType === 'dine_in' && o.tableNumber ? `${o.tableNumber} · ${type}` : type;
}

/**
 * BE-OO-28 hints worth a manager's look on the approval card, in plain words.
 * `firstOrderOnTable` and `newDevice` are true for most QR orders, so they
 * stay off the card; unknown flags are skipped.
 */
const RISK_FLAG_LABELS: Readonly<Record<string, string>> = {
  tableNotSeated: "Table wasn't seated yet",
  repeatRejectedDevice: 'Rejected here before',
  farFromStore: 'Ordered from far away',
};

export function riskFlagLabels(o: Pick<OrderView, 'riskFlags'>): string[] {
  return o.riskFlags.flatMap((f) => (RISK_FLAG_LABELS[f] ? [RISK_FLAG_LABELS[f]] : []));
}

/**
 * "QR" / "Online" for customer orders; null for the POS. An app order has its
 * own chip (`AppOrderChip`, "Swiggy #4521") instead, so it is null here too.
 */
export function sourceLabel(o: Pick<OrderView, 'orderSource'>): string | null {
  return o.orderSource && o.orderSource !== 'pos' && o.orderSource !== 'aggregator'
    ? (ORDER_SOURCE_LABELS[o.orderSource] ?? null)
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
  label: statusLabel(ORDER_STATUS_META, s),
  tone: statusTone(ORDER_STATUS_META, s),
});
export const paymentStatus = (s: string) => ({
  label: statusLabel(ORDER_PAYMENT_STATUS_META, s),
  tone: statusTone(ORDER_PAYMENT_STATUS_META, s),
});
export const itemStatus = (s: string) => ({
  label: statusLabel(ITEM_STATUS_META, s),
  tone: statusTone(ITEM_STATUS_META, s),
});

/** "18 min", "1 h 04 min". */
export function ageText(fromIso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 60_000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

/** KDS clock: "4:07" under an hour, then "1 h 04". */
export function elapsedClock(fromIso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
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
  if (day === today) return `Today ${time}`;
  const d = new Date(iso);
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(d);
  return `${date}, ${time}`;
}

/** First item names for a compact row ("Masala dosa ×2, Chai ×2"). */
export function itemsSummary(o: Pick<OrderView, 'lines'>, max = 2): string {
  const live = o.lines.filter((l) => l.status !== 'cancelled');
  const head = live
    .slice(0, max)
    .map((l) => (l.quantity > 1 ? `${l.name} ×${l.quantity}` : l.name));
  const more = live.length - head.length;
  return more > 0 ? `${head.join(', ')} +${more}` : head.join(', ') || 'No items';
}

/** Live item count (cancelled lines excluded). */
export const itemCount = (o: Pick<OrderView, 'lines'>): number =>
  o.lines.filter((l) => l.status !== 'cancelled').reduce((n, l) => n + l.quantity, 0);
