import type { Prisma } from '@prisma/client';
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
  let currentYear: number;
  let currentMonth: number; // 1-based
  if (timeZone && isValidTimeZone(timeZone)) {
    const key = formatDateOnlyInTz(now, timeZone);
    currentYear = Number(key.slice(0, 4));
    currentMonth = Number(key.slice(5, 7));
  } else {
    currentYear = now.getFullYear();
    currentMonth = now.getMonth() + 1;
  }
  if (startMonth === 1) return String(currentYear);
  // For non-January starts (e.g., April for India)
  if (currentMonth >= startMonth) {
    return `${currentYear}-${String(currentYear + 1).slice(2)}`;
  }
  return `${currentYear - 1}-${String(currentYear).slice(2)}`;
}

export function formatInvoiceNumber(
  prefix: string,
  fy: string,
  seq: number,
): string {
  return `${prefix}/${fy}/${String(seq).padStart(4, '0')}`;
}

/**
 * Increment the business's invoice counter with `tx` and return the number,
 * or null when tax/invoicing is not enabled. Commits or rolls back with the
 * caller's transaction, so a failed payment never burns a number.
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
  const prefix = taxSettings.invoicePrefix || 'INV';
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
  return formatInvoiceNumber(prefix, fy, counter.lastNumber);
}
