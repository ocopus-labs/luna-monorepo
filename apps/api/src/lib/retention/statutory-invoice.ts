import { Prisma } from '@prisma/client';
import { RETENTION } from '@ocopus/domain';

/**
 * Which order invoices must keep the recipient's details (compliance PR-3).
 *
 * CGST Rules 2017, Rule 46: a tax invoice carries (e) the name, address and
 * GSTIN of a registered recipient, and (f) for an unregistered recipient,
 * when the taxable supply is ₹50,000 or more, the name and address of the
 * recipient and the delivery address. Accounts are kept about 8 years (CGST
 * Act s.36). So when retention or erasure redacts a guest's contact copy on
 * an order, an order matching {@link statutoryInvoiceSql} inside the invoice
 * term keeps the name, the (sealed) address and the delivery address, and
 * loses only the phone, email and their indexes.
 *
 * The threshold is checked on the order total (tax included), which keeps a
 * little more than the rule needs, never less. Values are [legal]: see
 * `RETENTION` in `@ocopus/domain`.
 */

/** Contact keys a guest copy loses even on a statutory invoice. */
export const CONTACT_ONLY_KEYS = [
  'phone',
  'email',
  'phoneIndex',
  'phoneLast4',
] as const;

/** Every guest-identifying key of a contact copy (name and address too). */
export const GUEST_COPY_KEYS = [
  ...CONTACT_ONLY_KEYS,
  'name',
  'address',
] as const;

/** Keys that mark the buyer as GST-registered (a B2B invoice). */
export const BUYER_GSTIN_KEYS = ['gstin', 'taxId', 'gstNumber'] as const;

const textArray = (keys: readonly string[]) =>
  Prisma.sql`ARRAY[${Prisma.join(keys.map((k) => Prisma.sql`${k}`))}]::text[]`;

export const CONTACT_ONLY_KEYS_SQL = textArray(CONTACT_ONLY_KEYS);
export const GUEST_COPY_KEYS_SQL = textArray(GUEST_COPY_KEYS);

/** A timestamp parameter compared with a `TIMESTAMP(3)` (UTC) column. */
export function utcTimestamp(d: Date): Prisma.Sql {
  return Prisma.sql`${d.toISOString().slice(0, 23)}::timestamp`;
}

/**
 * True for an order (alias `o`) whose invoice must keep the recipient: an
 * issued invoice (`invoice_number` set, not cancelled) inside the invoice
 * term (`invoiceCutoff`), and either an INR total of at least
 * `RETENTION.largeB2cInvoiceInr` (Rule 46(f)) or a GST-registered buyer
 * (Rule 46(e)): a GSTIN on the copy, or the linked customer's `tax_id`
 * (where the order path reads the buyer GSTIN from).
 */
export function statutoryInvoiceSql(
  invoiceCutoff: Date,
  alias = 'o',
): Prisma.Sql {
  const a = Prisma.raw(`"${alias.replace(/[^a-z_]/gi, '')}"`);
  return Prisma.sql`(${a}."created_at" >= ${utcTimestamp(invoiceCutoff)}
    AND ${a}."invoice_number" IS NOT NULL AND ${a}."status" <> 'cancelled' AND (
    (${a}."currency" = 'INR' AND (CASE WHEN (${a}."pricing"->>'total') ~ '^-?[0-9]+([.][0-9]+)?$'
       THEN (${a}."pricing"->>'total')::numeric ELSE 0 END) >= ${RETENTION.largeB2cInvoiceInr})
    OR (jsonb_typeof(${a}."customer_info") = 'object' AND ${a}."customer_info" ?| ${textArray(BUYER_GSTIN_KEYS)})
    OR EXISTS (SELECT 1 FROM "customers" bc WHERE bc."id" = ${a}."customer_id"
               AND bc."restaurant_id" = ${a}."restaurant_id" AND bc."tax_id" IS NOT NULL)
  ))`;
}

const DAY_MS = 86_400_000;

/** The start of the invoice term, `RETENTION.invoiceFieldYears` before `now`. */
export function invoiceTermCutoff(now: Date): Date {
  return new Date(now.getTime() - RETENTION.invoiceFieldYears * 365 * DAY_MS);
}
