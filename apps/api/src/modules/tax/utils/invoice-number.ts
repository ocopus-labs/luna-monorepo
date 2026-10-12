import type { Prisma } from '@prisma/client';
import {
  DEFAULT_INVOICE_PREFIX,
  financialYearLabel,
  invoiceNumberFor,
  type GstDocumentSeries,
} from '@ocopus/domain';
import type { TaxSettings } from '../interfaces';
import { DEFAULT_TAX_SETTINGS } from '../interfaces';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';

/**
 * Invoice-number allocation as a pure function over a transaction client, so
 * every "order became fully paid" path (staff payment, split, self-report
 * confirm, Razorpay, Stripe, Dodo) can assign the number inside its own
 * transaction without depending on TaxService (ORD-24).
 *
 * The number's shape comes from `@ocopus/domain` `invoiceNumberFor` (OFF-00,
 * CGST Rule 46(b): ≤ 16 characters, letters, digits, `-`, `/`): the legacy
 * `INV/2026-27/0001` while FY 2026-27 numbers still fit, the compact
 * `INV2627/000123` otherwise and for every FY from 1 April 2027.
 */

/**
 * The financial year containing `now`, in the business's timezone (D10): an
 * invoice at 00:10 IST on 1 April belongs to the new year even though the
 * server's clock (UTC) still says 31 March. Without a zone the server's local
 * calendar is used (legacy callers only).
 */
export function financialYearFor(
  startMonth: number,
  now = new Date(),
  timeZone?: string,
): string {
  let year: number;
  let month: number; // 1-based
  if (timeZone && isValidTimeZone(timeZone)) {
    const key = formatDateOnlyInTz(now, timeZone);
    year = Number(key.slice(0, 4));
    month = Number(key.slice(5, 7));
  } else {
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }
  return financialYearLabel(startMonth, year, month);
}

/**
 * The Rule 46 number for `seq` in financial year `fy` (see `invoiceNumberFor`
 * for the transition rule). `financialYearStart` decides when the compact
 * shape becomes mandatory; it defaults to the label's own shape (`2026-27` →
 * April, `2026` → January).
 */
export function formatInvoiceNumber(
  prefix: string,
  fy: string,
  seq: number,
  financialYearStart = /^\d{4}$/.test(fy) ? 1 : 4,
  series: GstDocumentSeries = 'invoice',
): string {
  return invoiceNumberFor({
    prefix,
    financialYear: fy,
    financialYearStart,
    sequence: seq,
    series,
  }).number;
}

/**
 * Increment the business's invoice counter with `tx` and return the number,
 * or null when tax/invoicing is not enabled. Commits or rolls back with the
 * caller's transaction, so a failed payment never burns a number. One counter
 * per (business, FY) feeds both number shapes, so a sequence value is never
 * reused within a year, including across the switch to the compact shape.
 */
export async function assignInvoiceNumberInTx(
  tx: Pick<Prisma.TransactionClient, 'invoiceCounter' | 'restaurant'>,
  businessId: string,
): Promise<string | null> {
  const restaurant = await tx.restaurant.findUnique({
    where: { id: businessId },
    select: { settings: true, timezone: true },
  });
  if (!restaurant) return null;
  const settings = restaurant.settings as Record<string, unknown> | null;
  const taxSettings: TaxSettings = {
    ...DEFAULT_TAX_SETTINGS,
    ...(settings?.tax as Partial<TaxSettings>),
  };
  if (!taxSettings.enabled) return null;

  const fy = financialYearFor(
    taxSettings.financialYearStart,
    new Date(),
    restaurant.timezone ?? undefined,
  );
  const prefix = taxSettings.invoicePrefix || DEFAULT_INVOICE_PREFIX;
  const counter = await tx.invoiceCounter.upsert({
    where: {
      restaurantId_financialYear: {
        restaurantId: businessId,
        financialYear: fy,
      },
    },
    update: { lastNumber: { increment: 1 } },
    create: { restaurantId: businessId, financialYear: fy, lastNumber: 1 },
  });
  return formatInvoiceNumber(
    prefix,
    fy,
    counter.lastNumber,
    taxSettings.financialYearStart,
  );
}
