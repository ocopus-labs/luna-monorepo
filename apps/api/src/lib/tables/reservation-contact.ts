import {
  CUSTOMER_MANAGER_ROLES,
  maskEmailAddress,
  maskPhoneLast4,
} from '@ocopus/domain';

/**
 * Who reads a booking guest's full phone and email (CX13 follow-up to
 * CX12): MANAGER+ (SA/FO/OWNER/MANAGER), as on the customer list (D8,
 * BE-CUS-23). STAFF and ACCOUNTANT get the last four digits only, so they
 * still match a caller to a booking ("the one ending 3210") but can't copy
 * the number out. Unknown roles fail closed.
 */
export function seesFullGuestContact(role: string | null | undefined): boolean {
  return !!role && (CUSTOMER_MANAGER_ROLES as readonly string[]).includes(role);
}

/** `+91 98765 43210` → `3210`; null when there is no usable number. */
function lastFour(phone: unknown): string | null {
  if (typeof phone !== 'string') return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * A reservation (already decrypted) as the caller's role may read it: every
 * caller gets `customerPhoneMasked` (`•••• 3210`, '' without a phone) and
 * `customerEmailMasked`; only {@link seesFullGuestContact} roles keep
 * `customerPhone` / `customerEmail`, everyone else gets them as null. Apply
 * at the response boundary of every staff route that returns reservations
 * (list, detail, the online queue, every action's echo, a table's bookings).
 */
export function presentReservationContact<T>(
  reservation: T,
  role: string | null | undefined,
): T {
  if (!reservation || typeof reservation !== 'object') return reservation;
  const r = reservation as Record<string, unknown>;
  const phone = r.customerPhone;
  const email = typeof r.customerEmail === 'string' ? r.customerEmail : null;
  const full = seesFullGuestContact(role);
  return {
    ...r,
    customerPhone: full ? (phone ?? null) : null,
    customerEmail: full ? email : null,
    customerPhoneMasked: maskPhoneLast4(lastFour(phone)),
    customerEmailMasked: maskEmailAddress(email),
  } as T;
}

/** {@link presentReservationContact} over a list. */
export function presentReservationsContact<T>(
  reservations: readonly T[],
  role: string | null | undefined,
): T[] {
  return reservations.map((r) => presentReservationContact(r, role));
}

/**
 * A waitlist entry (already decrypted) under the same rule: every caller
 * gets `customerPhoneMasked` (`•••• 3210`, '' without a phone); only
 * {@link seesFullGuestContact} roles keep `customerPhone`, everyone else gets
 * it as null. Waitlist entries carry no email. Apply on every staff exit:
 * the HTTP routes, the `/waitlist` socket room and the assistant's tools.
 */
export function presentWaitlistContact<T>(
  entry: T,
  role: string | null | undefined,
): T {
  if (!entry || typeof entry !== 'object') return entry;
  const e = entry as Record<string, unknown>;
  const phone = e.customerPhone;
  return {
    ...e,
    customerPhone: seesFullGuestContact(role) ? (phone ?? null) : null,
    customerPhoneMasked: maskPhoneLast4(lastFour(phone)),
  } as T;
}

/** {@link presentWaitlistContact} over a list. */
export function presentWaitlistsContact<T>(
  entries: readonly T[],
  role: string | null | undefined,
): T[] {
  return entries.map((e) => presentWaitlistContact(e, role));
}
