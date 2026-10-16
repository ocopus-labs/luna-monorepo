import { PayloadTooLargeException } from '@nestjs/common';
import { FINANCE_EXPORT_MAX_ROWS } from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { INVOICED_PAYMENT_STATUSES } from 'src/lib/payments';
// The file, not the barrel: keeps the tax services cheap to unit-test.
import { decryptCustomerPii } from 'src/lib/crypto/customer-pii';
import type { FinanceRange } from 'src/lib/common/utils/finance-range.util';
import type { BuyerForReturn, InvoiceForReturn } from './gst-return';
import { validateRegistrationNumber } from './tax-validators';

/**
 * The rows a tax return is built from, tenant-scoped (BE-FIN-20/-21).
 * Invoices are settled orders (paid, partially refunded, refunded) in the
 * business currency whose invoice date (`invoicedAt`, D10) falls in
 * `[start, end)`; an order not stamped yet falls back to its creation.
 */
export interface ReturnInvoice extends InvoiceForReturn {
  /** OFF-05a: the time of supply when earlier than the invoice date. */
  suppliedAt: Date | null;
  status: string;
  paymentStatus: string;
  /**
   * The name on the order snapshot, for the VAT sales list. Only the name:
   * the snapshot also holds the phone and address, which no return needs.
   */
  customerName: string | null;
}

const nameOf = (info: unknown): string | null => {
  const name = (info as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
};

/**
 * The invoices of a period (D10, BE-FIN-20): orders whose tax point falls in
 * `[start, end)`, whatever their payment status is now. The tax point is the
 * invoice date, or for a sale taken offline and invoiced at sync the earlier
 * time of supply (`suppliedAt`, OFF-05a: CGST s.13(2)(a), the payment came
 * first), so the tax lands in the period the guest paid in. An invoice stays
 * in the period it was issued in even if the order is later reopened
 * (an item added after payment makes it `partial` again); rows never stamped
 * (none after the backfill) fall back to settled orders created in the window.
 */
export function invoiceWindowWhere(
  restaurantId: string,
  range: Pick<FinanceRange, 'start' | 'end'>,
  currency: string,
) {
  const window = { gte: range.start, lt: range.end };
  return {
    restaurantId,
    deletedAt: null,
    currency,
    OR: [
      { suppliedAt: window },
      { suppliedAt: null, invoicedAt: window },
      {
        invoicedAt: null,
        paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] },
        createdAt: window,
      },
    ],
  };
}

/** 413 `EXPORT_TOO_LARGE` above the finance export row limit (as payments/expenses). */
export function assertWithinExportLimit(rows: number): void {
  if (rows > FINANCE_EXPORT_MAX_ROWS) {
    throw new PayloadTooLargeException({
      code: 'EXPORT_TOO_LARGE',
      message: `This range has more than ${FINANCE_EXPORT_MAX_ROWS.toLocaleString('en-IN')} rows. Narrow it.`,
      details: { limit: FINANCE_EXPORT_MAX_ROWS, rows },
    });
  }
}

export async function loadReturnInvoices(
  prisma: Pick<PrismaService, 'order'>,
  restaurantId: string,
  range: Pick<FinanceRange, 'start' | 'end'>,
  currency: string,
): Promise<ReturnInvoice[]> {
  const orders = await prisma.order.findMany({
    where: invoiceWindowWhere(restaurantId, range, currency),
    // One more than the cap, to tell "exactly the cap" from "over it".
    take: FINANCE_EXPORT_MAX_ROWS + 1,
    orderBy: [{ invoicedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      orderNumber: true,
      invoiceNumber: true,
      invoicedAt: true,
      suppliedAt: true,
      createdAt: true,
      customerId: true,
      customerInfo: true,
      pricing: true,
      items: true,
      status: true,
      paymentStatus: true,
      taxRegime: true,
      channel: true,
    },
  });
  assertWithinExportLimit(orders.length);
  return orders.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    invoiceNumber: o.invoiceNumber,
    invoicedAt: o.invoicedAt ?? o.createdAt,
    suppliedAt: o.suppliedAt ?? null,
    customerId: o.customerId,
    customerName: nameOf(o.customerInfo),
    pricing: o.pricing,
    items: o.items,
    status: o.status,
    paymentStatus: o.paymentStatus,
    taxRegime: o.taxRegime,
    channel: o.channel,
  }));
}

/**
 * Buyers of these invoices: name and GSTIN only (never the phone). `taxId`
 * is encrypted at rest with a random IV, so it is decrypted here, then
 * trimmed and upper-cased so one GSTIN typed two ways is one buyer. Only a
 * value that passes the GSTIN check counts: a PAN, a typo, or ciphertext
 * left by a failed decrypt (wrong key) makes the buyer unregistered (B2C),
 * never a "GSTIN" printed in the return.
 */
export async function loadBuyers(
  prisma: Pick<PrismaService, 'customer'>,
  restaurantId: string,
  customerIds: readonly (string | null)[],
): Promise<Map<string, BuyerForReturn>> {
  const ids = [...new Set(customerIds.filter((v): v is string => !!v))];
  if (ids.length === 0) return new Map();
  const customers = await prisma.customer.findMany({
    where: { id: { in: ids }, restaurantId },
    select: { id: true, name: true, taxId: true },
  });
  return new Map(
    customers.map((c) => {
      const plain = decryptCustomerPii(c);
      const candidate =
        typeof plain.taxId === 'string' ? plain.taxId.trim().toUpperCase() : '';
      const gstin =
        candidate && validateRegistrationNumber('gst_india', candidate).valid
          ? candidate
          : null;
      return [
        c.id,
        { name: typeof plain.name === 'string' ? plain.name : '', gstin },
      ] as const;
    }),
  );
}
