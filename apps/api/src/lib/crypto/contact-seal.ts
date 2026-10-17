/**
 * Guest contact copies, encrypted at rest (compliance PR-2).
 *
 * An order, payment, delivery, waitlist entry, reservation or receipt delivery
 * keeps its own copy of the guest's contact details. Those copies follow the
 * `Customer` model: phone, email and address are field-encrypted
 * (`encryptField`, random IV), the name stays readable (orders, KOT and
 * invoices show it), and a `phoneLast4` plus a `phoneIndex` blind index sit
 * beside them so a masked display and an exact phone lookup never need the
 * plaintext. Everything else in the JSON (`trackingToken`, `paymentMethod`,
 * `endCustomerId`, `source`, …) is untouched, so JSON-path filters on those
 * keep working.
 *
 * Every writer goes through `sealContact` / `sealText` / `sealJson`; every
 * reader that needs the value calls `openContact` / `openText` / `openJson`
 * (or shows `maskContact`). All of them are idempotent and safe on legacy
 * plaintext rows, and with no key configured (dev) values pass through as
 * plaintext exactly like `Customer`.
 */
import { Prisma } from '@prisma/client';
import {
  blindIndexFilter,
  decryptField,
  decryptJsonField,
  encryptField,
  encryptJsonField,
  isCiphertextEnvelope,
} from './field-encryption';
import {
  customerPhoneIndex,
  phoneIndexCandidates,
  phoneLast4,
} from './customer-pii';

/** The keys of a contact JSON that are encrypted. */
export const SEALED_CONTACT_KEYS = ['phone', 'email', 'address'] as const;

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isEnvelope = (v: unknown): boolean =>
  typeof v === 'string' && isCiphertextEnvelope(v);

/**
 * How a writer trusts its input. A copy made from another stored row (order
 * split, the backfill) keeps a value that is already an envelope; a value from
 * a request (`untrusted`) is always encrypted, even if it looks like one, and
 * a client-sent `phoneIndex` / `phoneLast4` is ignored.
 */
export interface SealOptions {
  untrusted?: boolean;
}

/**
 * Encrypt a free-text contact value (phone, email, address line, recipient).
 * `null`/`undefined`/`''` pass through; an existing envelope is kept unless
 * the value came from a request (`untrusted`).
 */
export function sealText(
  value: string | null | undefined,
  opts: SealOptions = {},
): string | null {
  if (value == null) return null;
  if (value === '' || (!opts.untrusted && isEnvelope(value))) return value;
  return encryptField(value);
}

/** Decrypt a value `sealText` wrote; legacy plaintext passes through. */
export function openText(value: string | null | undefined): string | null {
  if (value == null) return null;
  return decryptField(value);
}

/**
 * Seal a JSON contact value kept in a Json column (`payments.billing_address`):
 * stored as the envelope string. `null` stays null; an envelope is kept.
 */
export function sealJson(
  value: unknown,
  opts: SealOptions = {},
): string | null {
  if (value == null) return null;
  if (!opts.untrusted && isEnvelope(value)) return value as string;
  return encryptJsonField(value);
}

/** Read a value `sealJson` wrote; legacy plaintext objects pass through. */
export function openJson<T = unknown>(value: unknown): T | null {
  if (value == null) return null;
  return decryptJsonField<T>(value);
}

/**
 * The guest-contact JSON as stored: phone, email and address encrypted, plus
 * `phoneLast4` and `phoneIndex`; the name and every other key as given.
 * Non-objects become `{}`. Idempotent: an already-sealed value is kept, so a
 * copy made from another sealed row (order split, payment from order) is
 * stable.
 */
export function sealContact(info: unknown, opts: SealOptions = {}): Json {
  if (!isRecord(info)) return {};
  const out: Json = { ...info };
  // A request's value is never taken as already sealed (SealOptions).
  const sealed = (v: unknown) => !opts.untrusted && isEnvelope(v);
  if (opts.untrusted) {
    delete out.phoneIndex;
    delete out.phoneLast4;
  }

  const phone = info.phone;
  if (typeof phone === 'string' && phone.trim() !== '' && !sealed(phone)) {
    const trimmed = phone.trim();
    out.phone = encryptField(trimmed);
    out.phoneLast4 = phoneLast4(trimmed);
    const idx = customerPhoneIndex(trimmed);
    if (idx) out.phoneIndex = idx;
    else delete out.phoneIndex;
  }

  const email = info.email;
  if (typeof email === 'string' && email.trim() !== '' && !sealed(email)) {
    out.email = encryptField(email.trim());
  }

  const address = info.address;
  if (address != null && address !== '' && !sealed(address)) {
    // Always JSON-encoded, so a string address and a structured one both
    // come back with their own type.
    out.address = encryptJsonField(address);
  }
  return out;
}

/**
 * The guest-contact JSON with phone, email and address decrypted (for a
 * notification send, a receipt, a DSR export, an admin reveal). The blind
 * index is dropped: it means nothing to a reader. Legacy plaintext rows pass
 * through. Non-objects become `{}`.
 */
export function openContact(info: unknown): Json {
  if (!isRecord(info)) return {};
  const out: Json = { ...info };
  delete out.phoneIndex;
  if (typeof info.phone === 'string') out.phone = decryptField(info.phone);
  if (typeof info.email === 'string') out.email = decryptField(info.email);
  if (info.address != null) out.address = decryptJsonField(info.address);
  return out;
}

/**
 * The guest-contact JSON as staff screens see it on an order: the name, the
 * last four digits of the phone, and every non-contact key. No phone, email,
 * address or blind index, in any form.
 */
export function maskContact(info: unknown): Json {
  if (!isRecord(info)) return {};
  const out: Json = { ...info };
  for (const k of SEALED_CONTACT_KEYS) delete out[k];
  delete out.phoneIndex;
  if (out.phoneLast4 == null && typeof info.phone === 'string') {
    // A legacy plaintext row: derive the masked digits, never the number.
    const last4 = isEnvelope(info.phone) ? null : phoneLast4(info.phone);
    if (last4) out.phoneLast4 = last4;
  }
  return out;
}

/**
 * An order (or anything carrying `customerInfo` / `deliveryAddress`) as an
 * HTTP response shows it to staff: `customerInfo` masked (name, last four
 * digits, non-contact keys) but with its delivery `address` opened, and
 * `deliveryAddress` decrypted (the kitchen, the bill and the rider need the
 * address on a delivery order, as before PR-2; a till delivery order keeps it
 * only in `customerInfo.address`). Phone and email stay masked. Never a
 * ciphertext envelope or a blind index on the wire. Non-objects pass through.
 */
export function presentOrderContact<T>(order: T): T {
  if (!isRecord(order)) return order;
  const out: Json = { ...order };
  if ('customerInfo' in out) {
    const masked = maskContact(out.customerInfo);
    const src = out.customerInfo;
    if (isRecord(src) && src.address != null && src.address !== '') {
      const address = decryptJsonField(src.address);
      if (!(typeof address === 'string' && isEnvelope(address))) {
        masked.address = address;
      }
    }
    out.customerInfo = masked;
  }
  if (typeof out.deliveryAddress === 'string') {
    out.deliveryAddress = decryptField(out.deliveryAddress);
  }
  if ('billingAddress' in out)
    out.billingAddress = openJson(out.billingAddress);
  if (Array.isArray(out.payments)) {
    out.payments = out.payments.map((p) => presentOrderContact(p));
  }
  if (isRecord(out.delivery)) {
    const d: Json = { ...out.delivery };
    if (typeof d.customerPhone === 'string') {
      d.customerPhone = decryptField(d.customerPhone);
    }
    if (typeof d.customerAddress === 'string') {
      d.customerAddress = decryptField(d.customerAddress);
    }
    out.delivery = d;
  }
  return out as T;
}

const isPlainObject = (v: unknown): v is Json => {
  if (!isRecord(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * {@link presentOrderContact} applied to every plain object carrying a
 * `customerInfo` key anywhere in a response (an order, `{ order }`,
 * `{ orders: [] }`, a payment, a delivery with its order), up to 6 levels
 * deep. Dates, Decimals and other class instances are left alone. What the
 * order, payment and display controllers' `GuestContactInterceptor` runs.
 */
export function presentContactDeep<T>(value: T, depth = 0): T {
  if (depth > 6) return value;
  if (Array.isArray(value)) {
    return value.map((v) => presentContactDeep(v, depth + 1)) as T;
  }
  if (!isPlainObject(value)) return value;
  const src = 'customerInfo' in value ? presentOrderContact(value) : value;
  const out: Json = {};
  for (const [k, v] of Object.entries(src as Json)) {
    out[k] =
      k === 'customerInfo' || k === 'billingAddress'
        ? v
        : presentContactDeep(v, depth + 1);
  }
  return out as T;
}

/** {@link presentOrderContact} over a list. */
export function presentOrdersContact<T>(orders: readonly T[]): T[] {
  return orders.map((o) => presentOrderContact(o));
}

/**
 * True when a contact JSON still holds a plaintext phone, email or address
 * (the backfill's work list; also what the PR-2 grep spec guards against).
 */
export function hasPlainContact(info: unknown): boolean {
  if (!isRecord(info)) return false;
  for (const k of SEALED_CONTACT_KEYS) {
    const v = info[k];
    if (v == null || v === '') continue;
    if (!isEnvelope(v)) return true;
  }
  return false;
}

/** True when a text column value is plaintext that should be sealed. */
export function isPlainText(value: string | null | undefined): boolean {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value !== 'REDACTED' &&
    !isEnvelope(value)
  );
}

/**
 * A `where` fragment finding orders/payments whose sealed `customerInfo`
 * carries this phone, by blind index (current, then previous during a
 * rotation). Null for no key or no phone: never compare ciphertext.
 */
export function contactPhoneWhere(
  phone: string | null | undefined,
): Prisma.OrderWhereInput | null {
  const candidates = phone ? phoneIndexCandidates(phone) : [];
  if (candidates.length === 0) return null;
  const clauses = candidates.map((idx) => ({
    customerInfo: { path: ['phoneIndex'], equals: idx },
  }));
  return clauses.length === 1 ? clauses[0] : { OR: clauses };
}

/**
 * The `phoneIndex` filter for a text column paired with a `phone_index`
 * column (waitlist, reservations). Null with no key or no phone.
 */
export function phoneIndexWhere(
  phone: string | null | undefined,
): { phoneIndex: string | { in: string[] } } | null {
  const candidates = phone ? phoneIndexCandidates(phone) : [];
  return candidates.length
    ? { phoneIndex: blindIndexFilter(candidates) }
    : null;
}

/** The blind index to store beside a sealed phone column (null: none). */
export function phoneIndexFor(phone: string | null | undefined): string | null {
  if (!phone || isEnvelope(phone)) return null;
  return customerPhoneIndex(phone.trim()) || null;
}
