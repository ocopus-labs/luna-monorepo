import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { INVOICED_PAYMENT_STATUSES } from 'src/lib/payments';
// The file, not the barrel: keeps the tax services cheap to unit-test.
import { decryptCustomerPii } from 'src/lib/crypto/customer-pii';
import type { FinanceRange } from 'src/lib/common/utils/finance-range.util';
import type { BuyerForReturn, InvoiceForReturn } from './gst-return';

/**
 * The rows a tax return is built from, tenant-scoped (BE-FIN-20/-21).
 * Invoices are settled orders (paid, partially refunded, refunded) in the
 * business currency whose invoice date (`invoicedAt`, D10) falls in
 * `[start, end)`; an order not stamped yet falls back to its creation.
 */
export interface ReturnInvoice extends InvoiceForReturn {
  status: string;
  paymentStatus: string;
  customerInfo: unknown;
}

export async function loadReturnInvoices(
  prisma: Pick<PrismaService, 'order'>,
  restaurantId: string,
  range: Pick<FinanceRange, 'start' | 'end'>,
  currency: string,
): Promise<ReturnInvoice[]> {
  const window = { gte: range.start, lt: range.end };
  const orders = await prisma.order.findMany({
    where: {
      restaurantId,
      deletedAt: null,
      currency,
      paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] },
      OR: [{ invoicedAt: window }, { invoicedAt: null, createdAt: window }],
    },
    orderBy: [{ invoicedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      orderNumber: true,
      invoiceNumber: true,
      invoicedAt: true,
      createdAt: true,
      customerId: true,
      customerInfo: true,
      pricing: true,
      items: true,
      status: true,
      paymentStatus: true,
    },
  });
  return orders.map((o) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    invoiceNumber: o.invoiceNumber,
    invoicedAt: o.invoicedAt ?? o.createdAt,
    customerId: o.customerId,
    customerInfo: o.customerInfo,
    pricing: o.pricing,
    items: o.items,
    status: o.status,
    paymentStatus: o.paymentStatus,
  }));
}

/**
 * Buyers of these invoices: name and GSTIN only (never the phone). `taxId`
 * is encrypted at rest with a random IV, so it is decrypted here, then
 * trimmed and upper-cased so one GSTIN typed two ways is one buyer.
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
      const gstin =
        typeof plain.taxId === 'string' && plain.taxId.trim()
          ? plain.taxId.trim().toUpperCase()
          : null;
      return [
        c.id,
        { name: typeof plain.name === 'string' ? plain.name : '', gstin },
      ] as const;
    }),
  );
}
