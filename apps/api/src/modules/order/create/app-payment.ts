// CH-10: an app order's rates and payment row (OrderService.appOrderRates /
// pricingSettings / recordAppPaymentTx, unchanged; kept as static aliases).
import { businessPricingSettings } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import {
  generatePaymentNumber,
  generateReceiptNumber,
} from 'src/lib/common/utils/number-generator.util';
import type { AggregatorOrder } from '../order-aggregator';
import type {
  AppPaymentTx,
  CreateRates,
} from '../interfaces/order-create.interface';

export async function recordAppPaymentTx(
  tx: Prisma.TransactionClient,
  p: AppPaymentTx,
) {
  const now = new Date();
  return tx.payment.create({
    data: {
      paymentNumber: generatePaymentNumber(),
      businessId: p.businessId,
      orderId: p.order.id,
      orderNumber: p.order.orderNumber,
      currency: p.order.currency,
      amount: p.amount,
      method: 'aggregator',
      status: 'completed',
      customerInfo: {},
      taxDetails: {
        subtotal: p.pricing.subtotal,
        taxRate: 0,
        taxAmount: 0,
        total: p.pricing.total,
        taxRegime: p.app.taxRegime,
      },
      idempotencyKey: `aggregator:${p.order.id}`,
      processedBy: p.staffId,
      processedAt: now,
      receipt: {
        receiptNumber: generateReceiptNumber(),
        generatedAt: now.toISOString(),
        paymentMethod: 'aggregator',
        amountPaid: p.amount,
        transactionReference: `${p.app.channel}:${p.app.externalOrderId}`,
      },
    },
  });
}

export function appOrderRates(
  rates: CreateRates,
  app: AggregatorOrder | null,
): CreateRates {
  return app ? { taxRate: 0 } : rates;
}

export function pricingSettings(settings: unknown): CreateRates {
  return businessPricingSettings(settings);
}
