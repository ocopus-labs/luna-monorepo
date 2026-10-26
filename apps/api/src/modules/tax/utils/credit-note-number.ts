import type { Prisma } from '@prisma/client';
import { DEFAULT_INVOICE_PREFIX, type GstDocumentSeries } from '@ocopus/domain';
import type { TaxSettings } from '../interfaces';
import { financialYearFor, formatInvoiceNumber } from './invoice-number';
import { resolveTaxSettings, TAX_SETTINGS_ROW_SELECT } from './tax-settings';

/**
 * GST credit-note numbers for refunds (CGST Rule 53, Section 34).
 *
 * Rule: a refund gets a credit-note number when, and only when,
 *   1. the order it refunds already carries a tax invoice number (an unpaid,
 *      never-invoiced or non-tax order has nothing to credit), and
 *   2. the refund has a credit-note value (`creditNoteAmount > 0`): a refund
 *      that only returns a gateway surplus or an order-level overpayment
 *      reverses nothing on the invoice.
 * It does not depend on tax being enabled today: an invoice issued while it
 * was on still needs its credit note.
 *
 * The number comes from the business's note series (`@ocopus/domain`
 * `invoiceNumberFor` with `series: 'credit_note'`, e.g. `INV2627/C000012`),
 * with the business's invoice prefix and FY start month. The FY is the one
 * containing the REFUND's date in the business time zone, not the invoice's
 * (a March invoice refunded in April gets a note of the new year).
 *
 * One counter per business, FY and note kind (`gst_note_counters`), bumped by
 * an atomic upsert-increment (INSERT … ON CONFLICT DO UPDATE, which row-locks
 * the counter until the caller's transaction ends) inside the transaction
 * that completes the refund. Concurrent refunds queue on that row lock, so no
 * value is issued twice; a rolled-back refund rolls the increment back, so
 * the series has no gaps.
 */

export type GstNoteKind = Extract<
  GstDocumentSeries,
  'credit_note' | 'debit_note' | 'delivery_challan' | 'transfer_invoice'
>;

export interface IssuedGstNote {
  number: string;
  financialYear: string;
}

export interface CreditNoteRequest {
  /** The order's tax invoice number; null/empty → no credit note. */
  invoiceNumber: string | null | undefined;
  /** The refund's credit-note value; 0 or less → no credit note. */
  creditNoteAmount: number;
  /** When the refund happened (its credit-note date). */
  at: Date;
}

/** Whether a refund of this order gets a credit-note number (see the rule above). */
export function creditNoteDue(req: {
  invoiceNumber: string | null | undefined;
  creditNoteAmount: number;
}): boolean {
  return !!req.invoiceNumber && req.creditNoteAmount > 0.0001;
}

/**
 * Issue the next credit-note number with `tx`, or null when none is due.
 * Call once per refund, in the transaction that marks it completed; the
 * caller stores the result on the refund row.
 */
export async function assignCreditNoteNumberInTx(
  tx: Pick<Prisma.TransactionClient, '$queryRawUnsafe' | 'business'>,
  businessId: string,
  req: CreditNoteRequest,
): Promise<IssuedGstNote | null> {
  if (!creditNoteDue(req)) return null;
  return issueGstNoteNumberInTx(tx, businessId, 'credit_note', req.at);
}

/**
 * Issue the next number of one note series (`debit_note`, RX-09's
 * `delivery_challan`, RX-11's `transfer_invoice`) with `tx`, in the FY of `at` in the business time zone.
 * Same counter, lock and no-gap rule as credit notes. Null only when the
 * business is gone.
 */
export async function issueGstNoteNumberInTx(
  tx: Pick<Prisma.TransactionClient, '$queryRawUnsafe' | 'business'>,
  businessId: string,
  kind: GstNoteKind,
  at: Date,
): Promise<IssuedGstNote | null> {
  const restaurant = await tx.business.findUnique({
    where: { id: businessId },
    select: { ...TAX_SETTINGS_ROW_SELECT, timezone: true },
  });
  if (!restaurant) return null;
  const taxSettings: TaxSettings = resolveTaxSettings(restaurant);
  const financialYear = financialYearFor(
    taxSettings.financialYearStart,
    at,
    restaurant.timezone ?? undefined,
  );
  // One statement, so two refunds can never read the same value: the second
  // waits on the first's row lock and increments after it commits.
  const rows = await tx.$queryRawUnsafe<Array<{ last_number: number }>>(
    `INSERT INTO "gst_note_counters" ("business_id", "financial_year", "kind", "last_number", "updated_at")
     VALUES ($1, $2, $3, 1, CURRENT_TIMESTAMP)
     ON CONFLICT ("business_id", "financial_year", "kind")
     DO UPDATE SET "last_number" = "gst_note_counters"."last_number" + 1, "updated_at" = CURRENT_TIMESTAMP
     RETURNING "last_number"`,
    businessId,
    financialYear,
    kind,
  );
  const sequence = Number(rows?.[0]?.last_number);
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new Error('Could not assign the credit-note number');
  }
  return {
    number: formatInvoiceNumber(
      taxSettings.invoicePrefix || DEFAULT_INVOICE_PREFIX,
      financialYear,
      sequence,
      taxSettings.financialYearStart,
      kind,
    ),
    financialYear,
  };
}
