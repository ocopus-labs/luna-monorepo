import { ordinal, type WaitlistTracker } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';

/**
 * The waitlist tracker's words in the UI language. client-core's
 * `waitlistHeadline`/`waitlistDetail` stay English (they are shared with
 * tests and the staff side); these give the same sentences through messages.
 * "3rd in line" only exists in English: Hindi and Marathi take the plain
 * number ("लाइन में आपका 3 नंबर है").
 */
const place = (n: number): string => (getLocale() === 'en' ? ordinal(n) : String(n));

export function waitlistTitle(tracker: WaitlistTracker | null, expired: boolean): string {
  if (!tracker) return expired ? m.store_waitlist_title_expired() : m.store_waitlist_title_place();
  const name = tracker.business.name;
  const { status, position } = tracker.entry;
  if (status === 'notified') return m.store_waitlist_title_ready({ name });
  if (status === 'waiting')
    return position <= 1
      ? m.store_waitlist_title_next({ name })
      : m.store_waitlist_title_position({ place: place(position), name });
  return m.store_waitlist_title_other({ name });
}

export function waitlistHeadlineText(t: Pick<WaitlistTracker, 'entry'>): string {
  switch (t.entry.status) {
    case 'notified':
      return m.store_waitlist_headline_ready();
    case 'seated':
      return m.store_waitlist_headline_seated();
    case 'cancelled':
    case 'no_show':
      return m.store_waitlist_headline_ended();
    default:
      return t.entry.position <= 1
        ? m.store_waitlist_headline_next()
        : m.store_waitlist_headline_position({ place: place(t.entry.position) });
  }
}

export function waitlistDetailText(t: WaitlistTracker): string {
  const size = String(t.entry.partySize);
  switch (t.entry.status) {
    case 'notified':
      return m.store_waitlist_detail_ready();
    case 'seated':
      return '';
    case 'cancelled':
    case 'no_show':
      return m.store_waitlist_detail_ended();
    default:
      if (t.entry.position <= 1) return m.store_waitlist_detail_close({ size });
      return t.entry.estimatedWaitMinutes
        ? m.store_waitlist_detail_wait({ minutes: String(t.entry.estimatedWaitMinutes), size })
        : m.store_waitlist_detail_party({ size });
  }
}
