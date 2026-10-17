/**
 * Shared customer-PII encryption helpers so every write path (CustomerService,
 * the customer-auth linker, online-order self-signup) produces the SAME shape:
 * encrypted phone/email/address/taxId plus the deterministic blind indexes used
 * for equality/search/dedup. Keeping this in one place is what stops a caller
 * from silently persisting plaintext, unindexed rows that other paths can't find.
 */
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  encryptField,
  encryptJsonField,
  decryptField,
  decryptJsonField,
  blindIndex,
  blindIndexCandidates,
  blindIndexFilter,
  isEncryptionEnabled,
} from './field-encryption';
import { normalizePhone } from '../common/utils/phone.util';

/**
 * The value a phone blind index is computed from.
 *
 * `blindIndex` only lowercases and trims — an email normalizer, which leaves
 * `"+91 98765 43210"` and `"9876543210"` hashing differently even though they
 * are one handset. Folding to E.164 first is what makes the index a real dedup
 * key. Unparseable input falls back to the raw string so it still hashes to
 * something stable rather than throwing (legacy rows only: new writes go
 * through `resolveCustomerPhone`, which refuses it).
 */
function phoneIndexInput(phone: string): string {
  return normalizePhone(phone) ?? phone;
}

/** The last four digits of a phone, for masked display (`•••• 3210`). */
export function phoneLast4(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export interface ResolvedCustomerPhone {
  /** Canonical E.164, e.g. `+919876543210`. */
  e164: string;
  /** HMAC blind index over the E.164 value, or '' with no BLIND_INDEX_KEY. */
  index: string;
  last4: string;
}

/**
 * The one way a typed phone becomes a customer lookup key (BE-CUS-12): E.164
 * in `DEFAULT_PHONE_REGION` (IN), then the blind index over that. Every find,
 * search, create, update, linker, QR and online path goes through here, so
 * `9876543210`, `09876543210` and `+91 98765 43210` are one customer.
 *
 * Returns null for input that is not a valid number.
 */
export function resolveCustomerPhone(
  input: string | null | undefined,
  region?: string,
): ResolvedCustomerPhone | null {
  const e164 = normalizePhone(input, region);
  if (!e164) return null;
  return {
    e164,
    index: blindIndex(e164),
    last4: e164.slice(-4),
  };
}

/** `resolveCustomerPhone`, or 400 `CUSTOMER_PHONE_INVALID`. */
export function resolveCustomerPhoneOrThrow(
  input: string | null | undefined,
  region?: string,
): ResolvedCustomerPhone {
  const resolved = resolveCustomerPhone(input, region);
  if (!resolved) {
    throw new BadRequestException({
      message: 'Enter a valid mobile number.',
      code: 'CUSTOMER_PHONE_INVALID',
    });
  }
  return resolved;
}

/** Lowercased, trimmed email: the value the email blind index is taken over. */
export function normalizeCustomerEmail(
  email: string | null | undefined,
): string | null {
  const v = (email ?? '').trim().toLowerCase();
  return v ? v : null;
}

/** Blind index for an email lookup ('' with no BLIND_INDEX_KEY). */
export function customerEmailIndex(email: string): string {
  const v = normalizeCustomerEmail(email);
  return v ? blindIndex(v) : '';
}

export interface CustomerPiiInput {
  phone?: string;
  email?: string | null;
  address?: unknown;
  taxId?: string | null;
}

/**
 * Encrypt the provided PII fields and (re)compute the phone/email blind indexes.
 * Only keys present in `fields` are written, so this serves both create and
 * partial update. With encryption disabled (dev, no key) values pass through as
 * plaintext and the indexes are null.
 */
export function buildEncryptedCustomerPii(
  fields: CustomerPiiInput,
): Record<string, unknown> {
  const enc = isEncryptionEnabled();
  const data: Record<string, unknown> = {};

  if (fields.phone !== undefined) {
    // Store the canonical form, not just the index: with no keys (dev) the
    // plaintext column is what a lookup compares against.
    const phone = normalizePhone(fields.phone) ?? fields.phone;
    data.phone = enc ? encryptField(phone) : phone;
    // The blind index is the only reliable equality/dedup key once phone is
    // encrypted with a random IV (same phone → different ciphertext). It is
    // computed whenever BLIND_INDEX_KEY is set; the boot check requires both
    // keys or neither (BE-CUS-14).
    data.phoneIndex = blindIndex(phoneIndexInput(phone)) || null;
    data.phoneLast4 = phoneLast4(phone);
  }

  if (fields.email !== undefined) {
    const email = normalizeCustomerEmail(fields.email);
    if (email) {
      data.email = enc ? encryptField(email) : email;
      data.emailIndex = blindIndex(email) || null;
    } else {
      data.email = null;
      data.emailIndex = null;
    }
  }

  if (fields.address !== undefined) {
    data.address =
      fields.address == null
        ? null
        : enc
          ? encryptJsonField(fields.address)
          : fields.address;
  }

  if (fields.taxId !== undefined) {
    data.taxId = fields.taxId
      ? enc
        ? encryptField(fields.taxId)
        : fields.taxId
      : null;
  }

  return data;
}

/**
 * Decrypt a customer row's PII back to plaintext for API responses. Safe on
 * legacy plaintext rows and when encryption is disabled (values pass through).
 */
export function decryptCustomerPii<T extends Record<string, any>>(
  customer: T,
): T {
  if (!customer) return customer;
  return {
    ...customer,
    ...(customer.phone != null && { phone: decryptField(customer.phone) }),
    ...(customer.email != null && { email: decryptField(customer.email) }),
    ...(customer.taxId != null && { taxId: decryptField(customer.taxId) }),
    ...(customer.address != null && {
      address: decryptJsonField(customer.address),
    }),
  };
}

/**
 * The blind index to use for phone equality/dedup, or '' when the blind-index
 * key is not configured — in which case callers compare the plaintext E.164
 * `phone` column (dev only; production requires the keys).
 */
export function customerPhoneIndex(phone: string): string {
  return blindIndex(phoneIndexInput(phone));
}

/**
 * A Prisma `where` fragment that finds a customer by phone in one business:
 * the blind index when keyed, the plaintext E.164 column otherwise. Never a
 * `where: {phone}` over ciphertext.
 */
export function customerPhoneWhere(
  resolved: ResolvedCustomerPhone,
): Prisma.CustomerWhereInput {
  if (!resolved.index) return { phone: resolved.e164 };
  // During a blind-index rotation a row may still hold the previous
  // version's index (compliance PR-2): try current, then previous.
  return {
    phoneIndex: blindIndexFilter(blindIndexCandidates(resolved.e164)),
  };
}

/**
 * Every phone blind index a stored row may hold for `phone` (current version
 * first, then the previous one during a rotation); `[]` with no key.
 */
export function phoneIndexCandidates(phone: string): string[] {
  return blindIndexCandidates(phoneIndexInput(phone));
}

/** The `where` fragment for an exact email lookup (see `customerPhoneWhere`). */
export function customerEmailWhere(
  email: string,
): Prisma.CustomerWhereInput | null {
  const v = normalizeCustomerEmail(email);
  if (!v) return null;
  const candidates = blindIndexCandidates(v);
  return candidates.length
    ? { emailIndex: blindIndexFilter(candidates) }
    : { email: v };
}

/** Display name for an erased customer row; orders and invoices show it. */
export const ERASED_CUSTOMER_NAME = 'Erased customer';

/**
 * Which customer rows to crypto-erase. Every selector is tenant-bounded except
 * `endCustomerId`, which by design spans the businesses that end customer used
 * (customer-auth DSR).
 */
export type EraseCustomerSelector =
  | { restaurantId: string; customerIds: string[] }
  | { restaurantIds: string[] }
  | { endCustomerId: string };

/**
 * Crypto-erase customer rows in place (BE-CUS-13, -15, -30): one statement,
 * a per-row `REDACTED-<md5(id)>` placeholder in the NOT NULL `phone` (so two
 * rows never collide on anything), every other PII column nulled, the blind
 * indexes and `phone_last4` cleared, `status = 'erased'`. Orders keep
 * `customer_id`, so GST records survive and read "Erased customer".
 *
 * Shared by owner-account erasure, end-customer erasure and the per-customer
 * erase endpoint, so the three can't drift. Returns the number of rows.
 */
export async function eraseCustomerPii(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  selector: EraseCustomerSelector,
  erasedBy: string | null,
): Promise<number> {
  let where: Prisma.Sql;
  if ('customerIds' in selector) {
    if (selector.customerIds.length === 0) return 0;
    where = Prisma.sql`"restaurant_id" = ${selector.restaurantId} AND "id" IN (${Prisma.join(selector.customerIds)})`;
  } else if ('restaurantIds' in selector) {
    if (selector.restaurantIds.length === 0) return 0;
    where = Prisma.sql`"restaurant_id" IN (${Prisma.join(selector.restaurantIds)})`;
  } else {
    where = Prisma.sql`"end_customer_id" = ${selector.endCustomerId}`;
  }
  return tx.$executeRaw`
    UPDATE "customers" SET
      "name" = ${ERASED_CUSTOMER_NAME},
      "phone" = 'REDACTED-' || md5("id"),
      "email" = NULL,
      "tax_id" = NULL,
      "address" = NULL,
      "notes" = NULL,
      "tags" = '{}',
      "phone_index" = NULL,
      "email_index" = NULL,
      "phone_last4" = NULL,
      "phone_needs_review" = false,
      "stripe_customer_id" = NULL,
      "status" = CASE WHEN "status" = 'merged' THEN 'merged' ELSE 'erased' END,
      "erased_at" = COALESCE("erased_at", NOW()),
      "erased_by" = COALESCE("erased_by", ${erasedBy}),
      "updated_at" = NOW()
    WHERE ${where}`;
}

/**
 * Find a business's live customer by phone, or create one, with the same
 * encrypted-PII contract as every other writer (BE-CUS-12, -17). The phone is
 * normalised to E.164 first (400 `CUSTOMER_PHONE_INVALID` otherwise), and a
 * concurrent create of the same phone (P2002 on `phone_index`) re-reads the
 * winner instead of surfacing a 500 at checkout.
 */
export async function findOrCreateCustomerByPhone(
  db: Pick<Prisma.TransactionClient, 'customer'>,
  args: {
    restaurantId: string;
    phone: string;
    name: string;
    createdBy: string;
    email?: string | null;
  },
) {
  const resolved = resolveCustomerPhoneOrThrow(args.phone);
  const where: Prisma.CustomerWhereInput = {
    restaurantId: args.restaurantId,
    ...customerPhoneWhere(resolved),
    status: { in: ['active', 'inactive'] },
  };
  const found = await db.customer.findFirst({ where });
  if (found) return found;
  try {
    return await db.customer.create({
      data: {
        restaurantId: args.restaurantId,
        name: args.name,
        createdBy: args.createdBy,
        ...buildEncryptedCustomerPii({
          phone: resolved.e164,
          ...(args.email !== undefined && { email: args.email }),
        }),
      } as Prisma.CustomerUncheckedCreateInput,
    });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const winner = await db.customer.findFirst({ where });
      if (winner) return winner;
    }
    throw err;
  }
}
