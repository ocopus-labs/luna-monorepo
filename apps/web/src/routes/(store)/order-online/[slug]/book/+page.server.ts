import {
  ApiError,
  fetchBookingConfig,
  fetchBookingSlots,
  type BookingSlots,
  type PublicBookingConfig,
} from '@ocopus/client-core';
import { redirectOnMaintenance, serverStoreClient } from '$lib/server/store';
import type { PageServerLoad } from './$types';

/**
 * `/<slug>/book` (consumer-pages-plan v2 §8, CX12): the booking page's first
 * paint. The config (party range, the date strip, request or instant, the
 * owner's note) and the slot grid of the first open date for a party of two
 * are read on the server, so the page opens with real times. Choosing
 * another date or party reads the grid in the browser. No session is read
 * here: signing in and the phone check happen in place on the page.
 *
 * `off`: the business takes no online bookings (404 `BOOKING_NOT_AVAILABLE`,
 * or 409 `ONLINE_BOOKINGS_UNAVAILABLE` when its plan doesn't include them,
 * pricing v3): the page says so and offers a call or the home, never a dead
 * end.
 */
export const load: PageServerLoad = async (event) => {
  const parent = await event.parent();
  type Out = {
    booking: PublicBookingConfig | null;
    slots: BookingSlots | null;
    bookingState: 'ok' | 'off' | 'unreachable';
  };
  if (parent.state !== 'ok' || !parent.home) {
    return { booking: null, slots: null, bookingState: 'unreachable' } satisfies Out;
  }
  const slug = parent.home.business.slug;
  const client = serverStoreClient(event);
  try {
    const booking = await fetchBookingConfig(client, slug);
    const first = booking.dates.find((d) => d.open)?.date ?? null;
    const party = Math.min(Math.max(2, booking.party.min), booking.party.max);
    const slots = first
      ? await fetchBookingSlots(client, slug, first, party).catch(() => null)
      : null;
    return { booking, slots, bookingState: 'ok' } satisfies Out;
  } catch (err) {
    redirectOnMaintenance(err, event);
    if (
      err instanceof ApiError &&
      (err.code === 'BOOKING_NOT_AVAILABLE' || err.code === 'ONLINE_BOOKINGS_UNAVAILABLE')
    ) {
      return { booking: null, slots: null, bookingState: 'off' } satisfies Out;
    }
    return { booking: null, slots: null, bookingState: 'unreachable' } satisfies Out;
  }
};
