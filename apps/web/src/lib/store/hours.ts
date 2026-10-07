import type { StoreState } from '@ocopus/client-core';

/** "11:00 am", or "Thu 11:00 am" when it isn't today, in the business zone. */
export function openingTime(iso: string, timeZone: string, now = new Date()): string {
  const at = new Date(iso);
  const day = (d: Date) => d.toLocaleDateString('en-IN', { timeZone, dateStyle: 'short' });
  const time = at.toLocaleTimeString('en-IN', { timeZone, hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(now)) return time;
  const weekday = at.toLocaleDateString('en-IN', { timeZone, weekday: 'short' });
  return `${weekday} ${time}`;
}

/** The header's status line and its dot (ONL-FR-09). */
export function storeStatus(
  store: StoreState,
  timeZone: string,
  prepMinutes?: number,
): { text: string; tone: 'open' | 'closed'; closedLabel: string | null } {
  if (store.isOpen) {
    const parts = ['Open'];
    if (store.closesAt) parts.push(`closes ${openingTime(store.closesAt, timeZone)}`);
    if (prepMinutes) parts.push(`~${prepMinutes} min`);
    return { text: parts.join(' · '), tone: 'open', closedLabel: null };
  }
  const opens = store.nextOpenAt ? openingTime(store.nextOpenAt, timeZone) : null;
  return {
    text: opens ? `Closed · opens ${opens}` : 'Closed for now',
    tone: 'closed',
    closedLabel: opens ? `Closed · opens ${opens}` : 'Closed for now',
  };
}
