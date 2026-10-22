import { formatClockTime, formatDayKey, type DayPart } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for online table bookings (CX12): the guest booking page, the
 * tracker, the account list and the staff queue. Times on the booking grid
 * are wall-clock `HH:mm` in the outlet's zone, so they are formatted as
 * they are (never shifted through the device's zone).
 */

/** `20:00` → `8:00 pm` (the guest pages' 12-hour clock, in the UI language). */
export function slotClock(time: string): string {
  const [h, min] = time.split(':').map(Number);
  return formatClockTime(Date.UTC(2000, 0, 1, h ?? 0, min ?? 0), { timeZone: 'UTC' });
}

/** A date key as the guest reads it: Today, Tomorrow, else `Sat 24 Oct`. */
export function bookingDay(date: string, today: string): string {
  if (date === today) return m.store_book_today();
  if (date === nextDay(today)) return m.store_book_tomorrow();
  return formatDayKey(date);
}

/** `Sat 24 Oct · 8:00 pm` (or `Today · 8:00 pm`). */
export function bookingWhen(date: string, time: string, today?: string): string {
  const day = today ? bookingDay(date, today) : formatDayKey(date);
  return m.store_book_when({ day, time: slotClock(time) });
}

function nextDay(key: string): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function dayPartLabel(part: DayPart): string {
  if (part === 'morning') return m.store_book_morning();
  if (part === 'afternoon') return m.store_book_afternoon();
  return m.store_book_evening();
}

/** A guest's view of a booking's status, in words (never a colour alone). */
export function guestBookingStatus(status: string): string {
  switch (status) {
    case 'pending':
      return m.store_booking_status_pending();
    case 'confirmed':
      return m.store_booking_status_confirmed();
    case 'seated':
      return m.store_booking_status_seated();
    case 'completed':
      return m.store_booking_status_completed();
    case 'cancelled':
      return m.store_booking_status_cancelled();
    case 'no_show':
      return m.store_booking_status_no_show();
    default:
      return status;
  }
}

/** `30 min`, `1 hr`, `1 hr 30 min`, `1 day`, `2 days`. */
export function minutesWords(minutes: number): string {
  if (minutes <= 0) return m.store_book_minutes({ count: 0 });
  if (minutes % 1440 === 0) return m.store_book_days({ count: minutes / 1440 });
  const h = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (h === 0) return m.store_book_minutes({ count: rest });
  if (rest === 0) return m.store_book_hours({ count: h });
  return m.store_book_hours_minutes({ hours: h, minutes: rest });
}
