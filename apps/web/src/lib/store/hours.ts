import { uiDateLocale, type StoreState } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/** "11:00 am", or "Thu 11:00 am" when it isn't today, in the business zone. */
export function openingTime(iso: string, timeZone: string, now = new Date()): string {
  const at = new Date(iso);
  // Same-day test in a fixed locale; the words in the UI language (Western digits).
  const day = (d: Date) => d.toLocaleDateString('en-IN', { timeZone, dateStyle: 'short' });
  const locale = uiDateLocale();
  const time = at.toLocaleTimeString(locale, { timeZone, hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(now)) return time;
  const weekday = at.toLocaleDateString(locale, { timeZone, weekday: 'short' });
  return `${weekday} ${time}`;
}

/** The header's status line and its dot (ONL-FR-09). */
export function storeStatus(
  store: StoreState,
  timeZone: string,
  prepMinutes?: number,
): { text: string; tone: 'open' | 'closed'; closedLabel: string | null } {
  if (store.isOpen) {
    const parts = [m.store_hours_open()];
    if (store.closesAt)
      parts.push(m.store_hours_closes({ time: openingTime(store.closesAt, timeZone) }));
    if (prepMinutes) parts.push(m.store_hours_prep({ minutes: prepMinutes }));
    return { text: parts.join(' · '), tone: 'open', closedLabel: null };
  }
  const opens = store.nextOpenAt ? openingTime(store.nextOpenAt, timeZone) : null;
  return {
    text: opens ? m.store_hours_closed_opens({ time: opens }) : m.store_hours_closed_now(),
    tone: 'closed',
    closedLabel: opens ? m.store_hours_closed_opens({ time: opens }) : m.store_hours_closed_now(),
  };
}
