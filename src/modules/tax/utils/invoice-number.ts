import type { Prisma } from '@prisma/client';
import type { TaxSettings } from '../interfaces';
import { DEFAULT_TAX_SETTINGS } from '../interfaces';

/**
 * Invoice-number allocation as a pure function over a transaction client, so
 * every "order became fully paid" path (staff payment, split, self-report
 * confirm, Razorpay, Stripe, Dodo) can assign the number inside its own
 * transaction without depending on TaxService (ORD-24).
 */

export function financialYearFor(startMonth: number, now = new Date()): string {
  const currentMonth = now.getMonth() + 1; // 1-based
  const currentYear = now.getFullYear();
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
    select: { settings: true },
  });
  if (!restaurant) return null;
  const settings = restaurant.settings as Record<string, unknown> | null;
  const taxSettings: TaxSettings = {
    ...DEFAULT_TAX_SETTINGS,
    ...(settings?.tax as Partial<TaxSettings>),
  };
  if (!taxSettings.enabled) return null;

  const fy = financialYearFor(taxSettings.financialYearStart);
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
