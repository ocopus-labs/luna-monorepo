import { unwrap, type Schema } from '@ocopus/contract';
import type { GuestLanguage, ReviewVisibility } from '@ocopus/domain/browser';
import { apiUrl, type PolicyClient } from '../http/clients';

/**
 * Online table bookings (consumer-pages-plan v2 §8; CX11 API, CX12 web).
 *
 * - **Guest:** the booking page (`/<slug>/book`: config + the slot grid for
 *   a date and party), create (signed in, verified phone), the tracker
 *   (`/b/<token>`: status, cancel until the cut-off, `.ics`, a review once
 *   seated) and the account's list (`/account/bookings`).
 * - **Staff:** Settings › Online bookings (owners and managers) and the
 *   online request queue on Reservations (reject, or reject as spam: MANAGER+).
 *
 * The server decides availability every time: the grid here is only what to
 * offer, and a create is checked again under the date's lock.
 */

export type PublicBookingConfig = Schema<'PublicBookingConfigDto'>;
export type BookingSlots = Schema<'BookingSlotsResponseDto'>;
export type BookingSlot = Schema<'BookingSlotDto'>;
export type BookingTracker = Schema<'BookingTrackerDto'>;
export type CreatedBooking = Schema<'CreateBookingResponseDto'>;
export type MyBookingRow = Schema<'MyBookingRowDto'>;
export type OnlineBookingSettingsResponse = Schema<'OnlineBookingSettingsResponseDto'>;
export type OnlineBookingSettingsValues = Schema<'OnlineBookingSettingsDto'>;
export type OnlineBookingSettingsPatch = Schema<'UpdateOnlineBookingSettingsDto'>;
export type BookingReviewSheet = Schema<'BookingReviewSheetDto'>;
export type BookingReviewResult = Schema<'BookingReviewResultDto'>;

// ─────────────────────────────── Guest ───────────────────────────────

export const bookingKeys = {
  config: (slug: string) => ['store', slug, 'booking'] as const,
  slots: (slug: string, date: string, party: number) =>
    ['store', slug, 'booking', 'slots', date, party] as const,
  tracker: (token: string) => ['booking', token] as const,
  mine: () => ['customer', 'bookings'] as const,
} as const;

export async function fetchBookingConfig(
  client: PolicyClient,
  slug: string,
): Promise<PublicBookingConfig> {
  return unwrap(
    client.api.GET('/api/v1/public/business/{slug}/booking', { params: { path: { slug } } }),
  );
}

export async function fetchBookingSlots(
  client: PolicyClient,
  slug: string,
  date: string,
  party: number,
): Promise<BookingSlots> {
  return unwrap(
    client.api.GET('/api/v1/public/business/{slug}/booking/slots', {
      params: { path: { slug }, query: { date, party } },
    }),
  );
}

export interface CreateBookingInput {
  readonly date: string;
  readonly time: string;
  readonly partySize: number;
  readonly name?: string;
  readonly note?: string;
  readonly locale?: GuestLanguage;
}

/** The request body: blank name and note are left out (the account's name is used). */
export function createBookingBody(input: CreateBookingInput): Schema<'CreateBookingDto'> {
  const name = input.name?.trim();
  const note = input.note?.trim();
  return {
    date: input.date,
    time: input.time,
    partySize: input.partySize,
    ...(name && { name }),
    ...(note && { note }),
    ...(input.locale && { locale: input.locale }),
  };
}

export async function createBooking(
  client: PolicyClient,
  slug: string,
  input: CreateBookingInput,
): Promise<CreatedBooking> {
  return unwrap(
    client.api.POST('/api/v1/public/business/{slug}/booking', {
      params: { path: { slug } },
      body: createBookingBody(input),
    }),
  );
}

export async function fetchBookingTracker(
  client: PolicyClient,
  token: string,
): Promise<BookingTracker> {
  return unwrap(client.api.GET('/api/v1/public/booking/{token}', { params: { path: { token } } }));
}

export async function cancelBooking(client: PolicyClient, token: string): Promise<BookingTracker> {
  return unwrap(
    client.api.POST('/api/v1/public/booking/{token}/cancel', { params: { path: { token } } }),
  );
}

/** "Add to calendar": the `.ics` download (a plain link; the API sends it as an attachment). */
export function bookingIcsUrl(baseUrl: string, token: string): string {
  return apiUrl(baseUrl, `/api/v1/public/booking/${encodeURIComponent(token)}/ics`);
}

export async function fetchMyBookings(client: PolicyClient): Promise<MyBookingRow[]> {
  const r = await unwrap(client.api.GET('/api/v1/customer-auth/me/bookings'));
  return r.bookings;
}

/** The account list split for its two sections (the API already orders each). */
export function splitMyBookings(rows: readonly MyBookingRow[]): {
  upcoming: MyBookingRow[];
  past: MyBookingRow[];
} {
  return {
    upcoming: rows.filter((r) => r.upcoming),
    past: rows.filter((r) => !r.upcoming),
  };
}

export async function fetchBookingReview(
  client: PolicyClient,
  token: string,
): Promise<BookingReviewSheet> {
  return unwrap(
    client.api.GET('/api/v1/public/booking/{token}/review', { params: { path: { token } } }),
  );
}

export interface BookingReviewInput {
  readonly rating: number;
  readonly text?: string;
  readonly visibility: ReviewVisibility;
  readonly displayName?: string;
}

/** Stars, words and who sees it; a second send edits. The name only goes with a public review. */
export function bookingReviewBody(input: BookingReviewInput): Schema<'UpdateMyReviewDto'> {
  const text = input.text?.trim();
  const name = input.displayName?.trim();
  return {
    rating: input.rating,
    visibility: input.visibility,
    ...(text && { text }),
    ...(name && input.visibility === 'public' && { displayName: name }),
  };
}

export async function submitBookingReview(
  client: PolicyClient,
  token: string,
  input: BookingReviewInput,
): Promise<BookingReviewResult> {
  return unwrap(
    client.api.POST('/api/v1/public/booking/{token}/review', {
      params: { path: { token } },
      body: bookingReviewBody(input),
    }),
  );
}

export async function deleteBookingReview(client: PolicyClient, token: string): Promise<boolean> {
  const r = await unwrap(
    client.api.DELETE('/api/v1/public/booking/{token}/review', { params: { path: { token } } }),
  );
  return r.deleted;
}

// ─────────────────────────────── Booking page helpers ───────────────────────────────

/** The guest's choices on the booking page, kept for this tab across a sign-in round trip. */
export interface BookingDraft {
  readonly party: number;
  readonly date: string | null;
  readonly time: string | null;
  readonly note: string;
  readonly name: string;
}

const DRAFT_KEY = (slug: string) => `ocopus:booking-draft:${slug}`;
const DRAFT_TTL_MS = 30 * 60 * 1000;

/** Keep the draft (session storage: this tab only, forgotten when it closes). */
export function saveBookingDraft(
  storage: Pick<Storage, 'setItem'> | null,
  slug: string,
  draft: BookingDraft,
): void {
  try {
    storage?.setItem(DRAFT_KEY(slug), JSON.stringify({ ...draft, at: Date.now() }));
  } catch {
    // Storage full or blocked: the guest picks again.
  }
}

/** The kept draft, if fresh and well-formed; it is removed as it is read. */
export function takeBookingDraft(
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null,
  slug: string,
  now = Date.now(),
): BookingDraft | null {
  try {
    const raw = storage?.getItem(DRAFT_KEY(slug));
    storage?.removeItem(DRAFT_KEY(slug));
    if (!raw) return null;
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (typeof d.at !== 'number' || now - d.at > DRAFT_TTL_MS) return null;
    const party = Number(d.party);
    if (!Number.isInteger(party) || party < 1 || party > 100) return null;
    const date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null;
    const time = typeof d.time === 'string' && /^\d{2}:\d{2}$/.test(d.time) ? d.time : null;
    return {
      party,
      date,
      time: date ? time : null,
      note: typeof d.note === 'string' ? d.note.slice(0, 300) : '',
      name: typeof d.name === 'string' ? d.name.slice(0, 60) : '',
    };
  } catch {
    return null;
  }
}

/** Sign-out on a shared phone: forget every kept booking draft (they hold a name and a note). */
export function forgetBookingDrafts(
  storage: Pick<Storage, 'key' | 'length' | 'removeItem'> | null,
): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith('ocopus:booking-draft:')) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** The part of the day a slot falls in, for grouping the grid. */
export type DayPart = 'morning' | 'afternoon' | 'evening';

export function dayPartOf(time: string): DayPart {
  const h = Number(time.slice(0, 2));
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

/** The grid grouped by part of the day, in order, leaving out empty parts. */
export function groupSlotsByDayPart<T extends { readonly time: string }>(
  slots: readonly T[],
): { part: DayPart; slots: T[] }[] {
  const parts: DayPart[] = ['morning', 'afternoon', 'evening'];
  return parts
    .map((part) => ({ part, slots: slots.filter((s) => dayPartOf(s.time) === part) }))
    .filter((g) => g.slots.length > 0);
}

/** Why a date has nothing to book, from its grid (null when something is free). */
export function slotsProblem(slots: readonly BookingSlot[]): 'closed' | 'full' | 'too_soon' | null {
  if (slots.length === 0) return 'closed';
  if (slots.some((s) => s.available)) return null;
  return slots.every((s) => s.reason === 'too_soon') ? 'too_soon' : 'full';
}

/** The next open date after `date` in the strip, for "Try <day>". */
export function nextOpenDate(
  dates: readonly { readonly date: string; readonly open: boolean }[],
  after: string,
): string | null {
  return dates.find((d) => d.open && d.date > after)?.date ?? null;
}

// ─────────────────────────────── Staff ───────────────────────────────

export const onlineBookingKeys = {
  settings: (businessId: string) => ['biz', businessId, 'settings-online-booking'] as const,
  /** Outside the `reservations` prefix: a reservation write doesn't refetch it at once (it polls). */
  queue: (businessId: string) => ['biz', businessId, 'online-booking-queue'] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });

export async function fetchOnlineBookingSettings(
  client: PolicyClient,
  businessId: string,
): Promise<OnlineBookingSettingsResponse> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/online-booking/settings', biz(businessId)),
  );
}

export async function saveOnlineBookingSettings(
  client: PolicyClient,
  businessId: string,
  patch: OnlineBookingSettingsPatch,
): Promise<OnlineBookingSettingsResponse> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/online-booking/settings', {
      ...biz(businessId),
      body: patch,
    }),
  );
}

/**
 * Turn down a booking request. `spam` (online requests only, MANAGER+):
 * nothing is sent and the guest's phone and device are blocked here for 30 days.
 */
export async function rejectReservation(
  client: PolicyClient,
  businessId: string,
  id: string,
  input: { readonly reason?: string; readonly spam?: boolean },
): Promise<void> {
  const reason = input.reason?.trim();
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/reservations/{id}/reject', {
      params: { path: { businessId, id } },
      body: { ...(reason && { reason }), ...(input.spam && { spam: true }) },
    }),
  );
}
